import { planningPeriodOf } from "../../config/planning-period";
import type { LaneCheckObserver } from "../lane-check-observer";
import { itemLabel } from "../../data/item-ref";
import { FactorioDataService } from "../../data/factorio-data-service";
import { ItemSet, compareItems, sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { outputLinesOfRun, withOutputLinesOfRun } from "./core-result";
import type { WitnessSummary } from "./takt-output-witness";
import type { InserterTimetableRecord } from "../timetable";
import type { TaktStepAttempt } from "../maker-log";
import { compareRateToCapacity, rateText } from "../../config/setpoint-rate";
import { ratioOf, type Ratio } from "../../entities/traits/ratio";
import { BuildCopies } from "../sequence/build-copies";
import { SIMULATION_BUDGET_TICKS, type SwingWindowCyclePruning } from "./clock-window-cycle-limit";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import assert from "../../common/assert";
import type { NotMadeClock } from "../why-not-stable";
import type { ClockAlternativeRun } from "../alternatives";
import { CodedError, reasonOf, type MakerLogSink } from "../maker-log";
import { createWitnessBlueprint } from "../witness-blueprint";
import type { WitnessProgram } from "./witness-feed-gates";
import { backendRun, orbitJudgingOn } from "./run-backend";
import { corePrepare } from "./core-check";
import { Config } from "../../config";
import { EnableControlOverrideConfig, judgedStartOf } from "../../config/schema";
import { assertInserterCoverage } from "../../config/inserter-coverage-validator";
import { validateCopies } from "../../config/copies-validator";
import { assertFlowAlongCopySpacing } from "../shared-lane-lanes";
import { assertFeasible } from "../feasibility/assert-feasible";
import { ignoredLcmItemsOf } from "../planner/composition";
import { buildPlanOfConfig } from "../planner/plan-build";
import { assertLaneCapacity } from "../../config/lane-capacity-validator";
import { splitterRouteNoteOf } from "../../config/splitter-feeds";
import { InserterClock, byProductOnlyInserters, clockWindowsOverWindowCycle, fuelOnlyInserters, isByProductOnlyInserter, alwaysEnabledInserters, unplannedInserterClocks } from "../sequence/unplanned-inserter-clock";
import { fillsAreObserved } from "../fill-report";
import type { ConfirmationCutEvent } from "../confirmation-cut";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import type { MovingPickupPhases } from "../moving-pickup-phase-starts";
import { Duration, OpenRange } from "../../data-types";
import { Entity, EntityRegistry, EntityId, handSizeFor, Inserter, Machine, ReadableEntityRegistry } from "../../entities";
import { Chest } from "../../entities/chest/chest";
import { TargetProductionRate } from "../target-production-rate";
import { InserterHandContents } from "../../state";
import Fraction, { fraction } from "../../data-types/fraction";
import { ClockSchedule, createSignalPerInserterBlueprint, mergedClockTicks, namesWindowInserters, SignalPerInserterBlueprint, splitClockWindows, SubtickClock } from "../blueprint";
import { FactorioBlueprint } from "../../blueprints/blueprint";
import { EntityTransferCountMap, SerializableTransferPlan } from "../sequence/cycle/swing-counts";
import { returnedTargetRefusal, TargetItem, targetInsertersOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import { mainProductRateOf, traitsOf } from "../../entities/traits/traits-of";
import { CraftingMargin, RandomAmountMargin, randomAmountMargins } from "../random-margins";
import { EXHAUST_CHECK_WINDOW_CYCLES, ExhaustPlan } from "../exhaust";
import { assertSeparateResultHands } from "../planner/exhaust";
import { InventoryTransferHistory, windowHistoryOf, type WindowTransferHistory } from "../sequence/inventory-transfer-history";
type EntityEnableControlOverrideMap = Map<string, EnableControlOverrideConfig>;
import { OutputCyclePlan, plannedWithFractionalSwings, usesEqualOutputShares } from "../sequence/cycle/output-cycle";
import { TakerOrder } from "../taker-order";
import { DeciderOrder, withWitnessDeciderOrder } from "../decider-order";
import { FullOutputChest } from "../full-output-chests";
import { ExportShortfall } from "../export-delivery";
import { Logger, defaultLogger } from "../../common/logger";
import { FuelLevelSeries, FuelPlan, fuelPlan } from "../fuel-view";
import { StockDetail, StockRecording } from "../machine-stock";
import { TimelineRecording, TimelineRecordingOptions } from "../timeline-recording";
import { DisturbanceTrialOptions, LossOutcome } from "../disturbance-trial";
import { SerializableTransferHistory, serializeTransferHistory } from "../sequence/transfer-history-serializer";
import { MachineFactsEntry } from "../insights";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { everyInputLaneIsDeadEnd, withEveryLaneEnd } from "../../entities/traits/lane-ends";
import { beltPickupCalibrationOf } from "../../entities/inserter/metadata/inserter-spec";
import { machineFactsOfEntity } from "../../entities/traits/machine-facts-of";
import { CompactStateTransitionHistory } from "../sequence/compact-history";
import type { TimeStudyWindowsReport } from "../candidates/time-study-windows";
import type { SearchReport } from "../candidates/search";
import { ClockBelt, SerializableClockWindows, backpressureHandTicks, fuelHandRoomTicks, fuelRoomTicks, laneHandRoomTicks, subtickClockForWindowCycle, withWindowsAtLeast, withWindowsLengthened } from "../clock";
import { ChestDrillClock, chestDrillClockLine, chestDrillWindows } from "../chest-drill-windows";
import { type FindPreviewObserver, withFindProductionTrial, withdrawFindCheck } from "../find-production-preview";
import type { TurnGroup } from "../turn-groups";
import type { SourceControl } from "../strategy-catalog";
import { AlwaysOnReason, AlwaysOnReasons, alwaysOnReasonsOf, classifyEntities } from "../enable-control-router";
import { canonicalKey, RUN_MEMO_MIN_TICKS, RunMemo, currentRunMemo, shortSampledStart } from "./run-memo";
import { MAX_SAMPLED_START_KEY_CHARACTERS, sampledStartInputs, type SampledStart } from "./sampled-start-memo";
import { shortStartKey, type ShortStartMemo } from "./short-start-memo";
import { countRunMemoHit, runsThatMakeWindows, withSampledRunWork, withTickPurpose } from "../tick-ledger";
import { AS_BUILT_START_PHASES, AsBuiltRun, AsBuiltStabilityCheck, FREE_RUNNING_CHECK_TICKS, completedAsBuiltCheck, laneHandRoomTrial, runAsBuiltCheck, runClockOnBuild, trialWithLoopWindows, withTrialWiring } from "../trial";

export { SIMULATION_BUDGET_TICKS };

/**
 * Maximum allowed deviation (in items) between actual and expected output transfers
 * when determining whether a simulation is considered stable.
 *
 * A tolerance of 1 accounts for minor trimming edge cases (e.g., back-swing wake-list
 * adjustments at window cycle boundaries) while remaining strict enough to reliably detect
 * real instability such as output running at 50% of the expected rate.
 */
export const LCM_STABILITY_TOLERANCE = 1;


export interface SerializableInserterClock {
    kind: InserterClock["kind"];
    /** Ticks between the starts of two windows; divides the window cycle unless the inserter has a clock of its own */
    modulus: number;
    /** The window is on a clock of its own that counts `modulus` ticks (fuel), so it is not among the clock windows of the window cycle */
    own_clock: boolean;
    /** The window within the first `modulus` ticks, as inclusive ticks */
    window: { start: number; end: number };
}


function serializeInserterClocks(clocks: ReadonlyMap<string, InserterClock>): Record<string, SerializableInserterClock> | undefined {
    if (clocks.size === 0) {
        return undefined;
    }
    return Object.fromEntries(Array.from(clocks, ([id, clock]) => [id, {
        kind: clock.kind,
        modulus: clock.modulus,
        own_clock: clock.own_clock,
        window: { start: clock.window.start_inclusive, end: clock.window.end_inclusive },
    }]));
}

/** The exported clock run over several window cycles, to show how a burner machine uses its fuel */
export interface FuelConsumptionView {
    /** Window cycles of the clock the view covers; the clock itself stays one window cycle */
    window_cycles: number;
    duration_ticks: number;
    /**
     * The tick the clocks of the game stand at in the first recorded tick, after the warm-up, where they run through it
     * (clocks of a whole-tick window cycle: `BuildRun`); absent where they start again with the recorded run, at 0
     */
    clock_tick_at_start?: number;
    /** The inserters that fill a fuel slot */
    fuel_inserter_ids: string[];
    /** The fuel inserters' transfers into the fuel slots over the view; false when none swung even over its longest tried length */
    fuel_swings_recorded: boolean;
    /** The fuel each burner machine held over the view */
    fuel_levels: FuelLevelSeries[];
    /** A burner machine had no fuel at all at some tick of the view */
    ran_out_of_fuel: boolean;
    transfer_history: SerializableTransferHistory;
    state_transition_history: CompactStateTransitionHistory;
}

/** What the build does when only the exported clock windows drive it, from the unshifted clock start */
export interface ClockOnlyRun {
    /** The unshifted first check's complete physical counter measurement, before long-run judgment. */
    observation_span?: SimulationStabilityCheck["observation_span"];
    transfer_history: SerializableTransferHistory;
    state_transition_history: CompactStateTransitionHistory;
}


export interface SimulationStabilityCheck {
    fluid_balance?: import("../../config/fluid-topology").FluidBalance;
    /** Complete physical counter span behind a fractional first-check mean; absent on ordinary one-period runs. */
    observation_span?: { ticks: number; window_cycles: number; output_items: number };
    /** The run moved its expected output, within a hand of tolerance (and the clock-only check held, when one ran) */
    holds: boolean;
    /** Total items transferred by output inserters during the simulation window cycle */
    actual_output_items: number;
    /** Expected items to be transferred by output inserters based on the crafting cycle plan */
    expected_output_items: number;
    /** The LCM value used in this simulation run */
    used_lcm: number;
    /**
     * Window cycles after which the simulated state repeats exactly. Only known for a run driven by clock windows alone
     * whose warmup reached the repeat. Above 1, the simulated window cycle is one of several that differ.
     */
    repeat_window_cycles?: number;
    /** Output items over repeat_window_cycles window cycles, required to match the expected output too; set when repeat_window_cycles is more than 1 */
    repeat_output_items?: number;
    /** Re-simulation driven only by the exported clock windows; absent when verify_as_built is disabled */
    as_built?: AsBuiltStabilityCheck;
    /**
     * The as-built output count the listing's check read on a clock that exports no control and whose planning run moved no
     * item: the listing can replace `as_built` later (a long-run mean, a rounded clock's own check), and this keeps the count
     * the clock was judged on. Absent on every other result.
     */
    checked_as_built_items?: number;
    /** The chests the output goes into that nothing empties and that are full where the run ended; absent when none is */
    full_output_chests?: FullOutputChest[];
    /** The export belts that received less than their consumers take over the window cycle judged; absent when none did */
    export_shortfalls?: ExportShortfall[];
}


export interface SwingAttemptResult {
    /** The terminal_swing_count value that was tried */
    terminal_swing_count: number;
    /** Whether this attempt produced stable output */
    holds: boolean;
    /** Actual items transferred by output inserters */
    actual_output_items: number;
    /** Expected items based on the crafting cycle plan */
    expected_output_items: number;
}


export interface SwingBackoffReport {
    output_swing_pruning?: { wait: number; skipped: number[] };
    /** An early derived strategy's real checks, separate from ordinary swing simulations. */
    primitive_grouped_attempt?: import("../round-robin-polling-primitive-policy").PrimitiveRoundRobinPollingAttemptReport;
    /** Counts refused by window cycle arithmetic, never simulated output/hold attempts. */
    window_cycle_limit_pruning?: SwingWindowCyclePruning;
    /** Whether the backoff loop was triggered (false when first attempt was stable or backoff is disabled) */
    triggered: boolean;
    /** The terminal_swing_count used in the first attempt */
    initial_terminal_swing_count: number;
    /** The stability result of the very first simulation attempt */
    initial_attempt: SwingAttemptResult;
    /** The terminal_swing_count that produced stable output, or null if none was found */
    stable_terminal_swing_count: number | null;
    /** Results for each swing count tried after the initial attempt */
    attempts: SwingAttemptResult[];
}


/** A taker the surplus guard gave a window for its hands alone (see `round_robin_polling` of BlueprintGenerationResult) */
export interface GuardedTaker {
    inserter_id: string;
    /** The tick its window opens */
    start: number;
    /** The hands it moves a window cycle, each started inside the window */
    hands: number;
    /** Ticks of one swing of the inserter */
    cycle_ticks: number;
}

export interface BlueprintGenerationResult {
    /** The simulation treats belts on opposite sides of a planned splitter route independently. */
    splitter_route_note?: string;
    /** Qualification of a clock that times the terminal outputs and leaves verified supply routes open. */
    output_witness?: WitnessSummary;
    /**
     * The enable windows closed earlier or dropped against ghost wakeups (generate-clock.ts, plan/ghost-windows.ts), each
     * as it was and as it is (null where dropped), with the ghost wakeups after it in the run of the clock before; absent
     * where none was
     */
    ghost_wakeup_windows?: { inserter_id: string; window: { start: number; end: number }; shaped: { start: number; end: number } | null; ghost_wake_ups: number }[];
    /**
     * "arithmetic" where the batched-swings windows were made by arithmetic from the plan's hands and the stock walk
     * (batched-arithmetic.ts) in place of being read off the planning run; absent where the planning run's were kept
     */
    window_maker?: "arithmetic";
    /** Actual final count/cycles of a secondary offered after a derived primitive primary. */
    secondary_planning?: import("../round-robin-polling-primitive-policy").SecondaryPlanningProvenance;
    /** Internal AUTO scheduling provenance; never an imported or saved user override. */
    primitive_round_robin_polling?: import("../round-robin-polling-primitive-policy").PrimitiveRoundRobinPollingPolicy;
    blueprint: FactorioBlueprint;
    /** What the combinators of the blueprint do, as data: what the recording harness wires and cuts a recording by */
    schedule: ClockSchedule;
    /** Decider windows exported in the blueprint, per entity id (before circuit latency) */
    clock_windows: SerializableClockWindows;
    /**
     * Ticks added to each window of an inserter that takes fuel off a belt as well as an ingredient, so that a hand of
     * fuel fits ahead of the hands the window is planned for (see fuelRoomTicks); empty when the clock has none.
     */
    fuel_hand_room_ticks: Record<string, number>;
    /** The belt the clock is made for; null when no inserter with windows picks up from a belt */
    belt: ClockBelt | null;
    /** For a fractional window cycle: the same windows on a subtick clock that runs the exact window cycle instead of rounding it */
    subtick?: { clock: SubtickClock; blueprint: FactorioBlueprint; schedule: ClockSchedule };
    /** The same windows with repeating parts checked against the clock modulo a divisor of the window cycle; absent when that saves nothing */
    modulo_blueprint?: FactorioBlueprint;
    modulo_schedule?: ClockSchedule;
    output_cycle_plan: OutputCyclePlan;
    simulation_duration: Duration;
    transfer_history: InventoryTransferHistory;
    /** Serializable transfer history for UI visualization */
    serializable_transfer_history: SerializableTransferHistory;
    /** The state transitions of the run, sealed (read them with transitionsOf or expandStateTransitionHistory) */
    serializable_state_transition_history: CompactStateTransitionHistory;
    /** Insertion limits, crafting time and output per craft of every machine */
    machine_facts: MachineFactsEntry[];
    /**
     * What the search of the candidate's transform tried and picked (see candidates/search.ts): the moved crafting
     * cycle of shifted swings with the range that works around it, the moved output swing of uneven output swings, the
     * padding of observed windows, the timing of full-hand output. Absent for a planned clock.
     */
    search?: SearchReport;
    /**
     * The clock-only check's unshifted run, when it is a different simulation than the histories above
     * (planned windows come from a run where inserters also wait on inventory). Absent when no clock-only
     * check ran or the histories above already are that run (observed windows).
     */
    clock_only_run?: ClockOnlyRun;
    /**
     * The clocks of the inserters outside the plan (fuel inserters, and inserters taking a by-product away), by inserter id:
     * the window repeats every `modulus` ticks of the clock. Absent when there are none.
     */
    unplanned_inserter_clocks?: Record<string, SerializableInserterClock>;
    /** What the burner machines use and the fuel clocks exported to refill them; absent when no inserter only fills a fuel slot */
    fuel_plan?: FuelPlan;
    /**
     * The exported clock run for several window cycles, when a machine burns fuel: a fuel inserter swings once in a few
     * window cycles, so one window cycle seldom shows it inserting. Extended only to show the fuel being consumed; the clock
     * and its checks stay one window cycle.
     */
    fuel_consumption_view?: FuelConsumptionView;
    /** The LCM value used in this simulation run */
    used_lcm: number;
    /** The effective terminal swing count (output swings per base cycle) used in this simulation run */
    used_terminal_swing_count: number;
    /** Result of post-simulation output stability check */
    stability_check: SimulationStabilityCheck;
    /** Report of output swing backoff attempts, present on all results returned by generateClockWithSwingBackoff */
    swing_backoff_report?: SwingBackoffReport;
    /** Serializable representation of planned transfer counts per inserter/drill, for UI display */
    serializable_transfer_plan: SerializableTransferPlan;
    /** The computed LCM before a period the planner set (`planningPeriodOf`) */
    computed_lcm: number;
    /** For observed windows (`timeStudyWindowsClock`, and `config.overrides.derive_clock_windows`) */
    derived_clock_windows?: TimeStudyWindowsReport;
    /**
     * Present when the exported clock has windows for the inserters of a loop of machines or that take out of one, which
     * the plan leaves always enabled (see `trialWithLoopWindows`): their ids, how many windows they had without, and
     * which of them are the loop's own inserters (`inLoopInserterWindows`), absent where none is. These windows only
     * reduce idle checks, so a ranking of clocks counts the inserters' windows as without them.
     */
    loop_windows?: { inserter_ids: string[]; window_count_without_loop_windows: number; in_loop_ids?: string[] };
    /**
     * Each drill that drops into a chest: the windows the clock gives it, from the windows of the inserters that take
     * from the chest (see chestDrillWindows), or why it stays always enabled. Absent when the build has none.
     */
    chest_drills?: ChestDrillClock[];
    /**
     * Why each inserter and drill the clock leaves always on has no wake window, by entity id; absent when the clock
     * leaves none on. An entity that is on with no reason here is one the planner does not say why of.
     */
    always_on_reasons?: AlwaysOnReasons;
    /**
     * The windows are the grouped hands rule's (see roundRobinPollingClock), and whether its inserters share windows; absent for any
     * other clock. `guarded_takers`: the takers the surplus guard gave a window for their hands alone, one span from `start`
     * (`(hands - 1) x cycle_ticks + 2` ticks), which the per-hand variant splits into a tick at each pick; absent where none is.
     */
    round_robin_polling?: { shared_windows: boolean; harmonic_window_cycle?: true; guarded_takers?: GuardedTaker[] };
    /**
     * The windows are the per-branch clock's (candidates/coordinated-sources.ts): which part each group of inserters, by the entity they take
     * from, took its windows from, and what the router gave each of their entities; absent for any other clock
     */
    coordinated_sources?: { parts: Record<string, string>; sources: SourceControl[] };
    /** Direct ingredient takers whose exclusive turns this maker verified, for clocks composed from those turns. */
    metered_takers?: string[];
    /** The output service observed around the chosen direct turns, or why the original output control was kept. */
    metered_output_windows?: Record<string, import("../candidates/metered-output-windows").OutputWindowDecision>;
    /** The windows given to the belt-fed inputs of the machines the chosen direct turns feed, or why their control was kept. */
    metered_input_windows?: Record<string, import("../candidates/metered-input-windows").InputWindowDecision>;
    /** A belt-fed window the inputs of those machines shared, moved to each machine's own turn, with their outputs; or why it was kept. */
    staggered_input_windows?: Record<string, import("../candidates/staggered-input-windows").StaggerDecision>;
    /**
     * Where parts of the build are copies of one another about one machine they share: each arm's windows copied from one region
     * onto its copies, or why the arm kept its own; absent where no part has a copy.
     */
    region_copies?: Record<string, import("../candidates/region-copies").RegionCopyDecision>;
    /**
     * A clock of one repeated group of machines, planned alone on its cut config, lifted onto every group of the build (the region
     * step, region-layer.ts): the group solved, the clock of it that was lifted, the arms that took its windows, and each other
     * group's shift where a machine the groups share forced one. Absent on every other clock.
     */
    region_layer?: import("../region-layer").RegionLayerDecision;
    /** The windows are of a planning run that counts every belt pickup from its entry, not from the take that freed it (see clockWithPickupsFromTheirEntry) */
    pickups_from_entry?: true;
    /**
     * Where results come by chance (a target that counts an item destroyed by a recycler): the room of the windows that
     * carry each result, and of each machine's crafting, against the spread of the game's amounts (random-margins.ts).
     * Absent for any other build.
     */
    random_margins?: { windows: RandomAmountMargin[]; crafting: CraftingMargin[] };
    /**
     * Where results come too rarely for whole hands in a window cycle: the windows of their takers, worked out by arithmetic,
     * one plan a machine (exhaust.ts), and whether the arithmetic holds (every container holds its results at the
     * worst moment of the window cycle in all but 1 in 740 window cycles). Absent for any other clock.
     */
    exhaust?: { plans: ExhaustPlan[]; holds: boolean };
}

/**
 * Options for blueprint generation.
 */
export interface GenerateClockOptions {
    /** Observes provisional production while the complete generation continues. */
    find_preview?: FindPreviewObserver;
    /** Logger for output messages (defaults to console) */
    logger?: Logger;
    /** Check the final selected clock for a repeat when its proof is sampled. */
    prove_selected_clock?: boolean;
    /** Record requests for a later priced proof without running that proof now. */
    record_proof_replay?: true;
    /** Re-simulate with only the exported clock windows and require that to be stable too (default false) */
    verify_as_built?: boolean;
    /**
     * The room for one more hand in the windows of an inserter that picks up from a belt (see laneHandRoomTicks).
     * "trial" gives it unless the clock-only check holds without it and not with it, or lands further from the
     * expected output with it (default; it costs a check); "always" gives it; "never" gives none, for windows
     * that are built as they are; "inside" gives none to the planning run's windows, which stay open the room's ticks
     * after their last pickup already (`handRoomInsideWindows`). Set by the generator, not by a config.
     */
    lane_hand_room?: "trial" | "always" | "never" | "inside";
    /** Make observed clocks with the full hand room outside their busy windows for a fallback check. */
    time_study_hand_room_outside?: boolean;
    /**
     * Lengthen the windows of an inserter that takes fuel off a belt as well as an ingredient (see fuelRoomTicks): by the
     * fill of a hand of fuel where its windows get no room for one more hand, and by the room for the hand the fuel delays
     * where they do and the fuel is on its near lane. Asked for when a clock does not hold the expected output without it
     * (see withFuelHandRoomWhereNeeded).
     */
    fuel_hand_room?: boolean;
    /** Also run the exported clock for several window cycles to show the fuel being consumed (default true; internal check runs never do) */
    fuel_consumption_view?: boolean;
    /**
     * Record the state the game would show for every entity over the run, for its timelines (default true). A check
     * run whose histories nobody reads leaves it out: working the state out for every entity every tick takes time.
     */
    factorio_states?: boolean;
    /** Also build the modulo-clock blueprint (default true; internal check runs never export it) */
    modulo_blueprint?: boolean;
    /** Called as generateClockAlternatives moves through its alternatives and their sub-steps */
    on_progress?: (progress: GenerationProgress) => void;
    /** Called when an assessed run is available. The final listing can replace or leave out an ordinary clock. */
    on_clock_arrival?: (run: ClockAlternativeRun) => void;
    /** Called with a short description of the current sub-step (clock-only checks, observed window derivation) */
    on_progress_detail?: (detail: string) => void;
    /** Called with each clock alternative that could not be made, and the generator's reason */
    on_not_made?: (clock: NotMadeClock) => void;
    /**
     * Called with each event of the maker log (maker-log.ts): what each maker made and why clocks were dropped. Read by
     * `generateClockAlternatives` only; with none, nothing is logged or timed, and no result changes.
     */
    maker_log?: MakerLogSink;
    /**
     * Called with each check of the shared lanes the generation makes, and each call that makes no rows (lane-check-observer.ts):
     * programmatic only, observer only. Read by `generateClockAlternatives`; with none, no event is made and no result changes.
     */
    on_lane_check?: LaneCheckObserver;
    /**
     * With `maker_log`: also run each listed clock that holds on one copy again on its windows narrowed to the ticks its run
     * needed, and log whether the run repeats (maker-log.ts, `MakerLogOptions.repeat_check`). No result changes.
     */
    maker_log_repeat_check?: boolean;
    /**
     * Make the clock with windows shared by the inserters that take into their machines at the same moment (see
     * roundRobinPollingClock), or not at all: it needs `verify_as_built`, and throws where no shared windows hold.
     */
    shared_windows?: boolean;
    /**
     * False leaves the inserters of a loop and those that take out of one always enabled, as every clock did before they
     * were given windows where the clock holds with them (see `trialWithLoopWindows`); "out-of-loop" gives windows only
     * to those that take out of it. The clock is made so again where the one with them does not get back from a loss:
     * first without the windows of the loop's own inserters, then without any.
     */
    loop_windows?: boolean | "out-of-loop";
    /**
     * Plan with fractional swings, the "Euclidean Swings" alternative: the output swings a cycle are the fraction the
     * machines make (e.g. 3/2), not rounded down, and an inserter alternates between whole swings over sub-cycles (see
     * OutputCyclePlan). Never planned without being asked for; absent, never false, so it is not in a run's key.
     */
    fractional_swings?: true;
    /**
     * Also run the strategies that are explored, not shipped (`STRATEGY_STATUS`), and report the best of their clocks beside the selection (`explored` of
     * ClockAlternativesResult). Read by the alternatives only, never by a clock maker; the selection is the shipped strategies' either way. Absent, never
     * false.
     */
    explore_strategies?: true;
    /**
     * The off switch of the confirmation cut (confirmation-cut.ts), which is on by default: a search's check of the hundred and
     * twelve start phases on a clock whose long run counts more wake-ups a minute than a stable clock already made checks the
     * dozen. False turns it off: every search's confirmation checks the hundred and twelve phases. The blast sets false from
     * CLOCK_CONFIRM_CUT=0. Read by `generateClockAlternatives` (Node generation: the blast and the CLI) and by a search task the
     * site's coordinator sends the stable clock on offer (`runClockAlternativeTask`), never by a clock maker. Absent, never true.
     */
    confirmation_cut?: false;
    /** Where the cut is on: called with each cut, for the cut log, and for a site task asked for its cuts (the worker's `reportCuts`) */
    on_confirmation_cut?: (cut: ConfirmationCutEvent) => void;
    /**
     * Set by the swing backoff on the counts it tries after the first one, where it makes the planned clock
     * (generateClockWithSwingBackoff with generateClockForConfig), and read by the planned clock's generator only, which takes it off before it makes or checks anything: where the planning run of
     * such a count does not hold and no maker of the planned clock can make a clock that holds from it, the clock is not
     * checked as built, since its verdict is false either way (see `noPlannedMakerCanHold`). Absent, never false.
     */
    backoff_count?: true;
    /**
     * Set by the whole-tick Takt calls only (the primary and the swing counts' calls, alternatives.ts), naming the call: where the
     * planned clock and its fallbacks do not hold as built, the clock is made once more from the planning run's steady window
     * cycle with room for the output hands that fill after their windows (`taktWindowRoomClock`, plan/takt-window-room.ts)
     */
    takt_window_room?: TaktStepAttempt;
    /**
     * The proof of every start phase, as CLOCK_PROOF_PHASES=1 turns it on (exhaustiveStartPhases, trial.ts), for the generation
     * that is given it: read by `generateClockAlternatives` and the planned clock's generator only, which turn it on for every check
     * inside them (`withStartPhaseProof`). A blast job sets it (`VariantJob.options`), since the blast clears the variable; no config
     * sets it. Absent or false, CLOCK_PROOF_PHASES alone decides.
     */
    prove_start_phases?: boolean;
}

export interface ItemQuantity {
    item: ItemRef;
    quantity: number;
}

/** What a machine holds when a run starts: see GenerateClockOptions.start_stock */
export interface MachineStartStock {
    /** Ingredients and products by item name; an item that is not named keeps what filling the machine left */
    items: ItemQuantity[];
    /** The crafting bar, 0 to 1: the part of a craft that is done (default: as filling the machine left it) */
    crafting_progress?: number;
    /** The productivity bar, with what it holds over 1 and has not paid out yet (default: as filling the machine left it) */
    bonus_progress?: number;
}


export interface GenerationProgress {
    /** Label of the alternative being generated */
    step: string;
    /** What that alternative is currently doing, when it reports sub-steps */
    detail?: string;
    /** Alternatives finished so far */
    completed: number;
    /** Total alternatives, once known */
    total: number | null;
}

/** The crafting plan and period a clock's trials need to preserve. */
export type FractionalSwings = Pick<RunOptions, "fractional_swings" | "exact_window_cycle" | "equal_output_shares">;

/**
 * How a run of a clock planned on this cycle is planned: with fractional swings where the cycle was (the "Fractional
 * swings" alternative), else as every other run
 */
export function fractionalSwingsOf(output_cycle_plan: OutputCyclePlan, period?: Ratio): FractionalSwings {
    return {
        ...(plannedWithFractionalSwings(output_cycle_plan) && { fractional_swings: true }),
        ...(usesEqualOutputShares(output_cycle_plan) && { equal_output_shares: true }),
        ...(period && { exact_window_cycle: period }),
    };
}

// The output swings a cycle the machines of a plan's run make, as fractional swings plan them; no serialized field
const fractional_starts = new WeakMap<OutputCyclePlan, Fraction>();

/**
 * The output swings a cycle the output machines of the run a plan was made in make before they block, before any count
 * is forced or made whole and without the belts backed up: where the "Euclidean Swings" alternative's first plan of
 * the build starts. Undefined for a plan made in no run (a target that counts an item destroyed, or arithmetic alone).
 */
export function fractionalStartOf(output_cycle_plan: OutputCyclePlan): Fraction | undefined {
    return fractional_starts.get(output_cycle_plan);
}

/**
 * Sets what `fractionalStartOf` reads of a plan made from data rather than by a run here (a run answered by the core: its
 * `plan_marks.fractional_start`). A plan a run here made has it set already.
 */
export function setFractionalStart(output_cycle_plan: OutputCyclePlan, start: Fraction): void {
    fractional_starts.set(output_cycle_plan, start);
}

/**
 * How a build is run: the start it is given, how long it runs, and what is recorded. Shared by the planning run and
 * the trial of a clock (`runBuild`).
 */
export interface RunOptions {
    /** Opt in to whole-bin judging and an orbit-sized loss hold in the simulator. */
    orbit_judging?: boolean;
    /** Step the full wait during loss trials when false. */
    cut_wait_jump?: boolean;
    /** Record every inserter's timetable. It changes nothing in the run: the fill ends where it ends without one (`align_fill` aligns it). */
    record_timetable?: boolean;
    /** Record only the judged span, using the compact timetable member. */
    timetable_span_only?: boolean;
    /**
     * With `record_timetable`: the timetable is the maker log's. The core's session counts the answer toward its bounds as the
     * same run without the timetable, so a logged generation keeps and drops the answers a quiet one does.
     */
    log_timetable?: boolean;
    /** Judge the first cycle of a longer whole-tick run. */
    first_cycle_stability?: boolean;
    final_hand_drops?: string;
    /** The verified period of the clock under trial, when it comes from a rate pair. */
    exact_window_cycle?: Ratio;
    /**
     * Plan the build's crafting cycle with fractional swings (GenerateClockOptions.fractional_swings): asked for by the
     * planning runs of that alternative, and by every run of a clock planned so (`fractionalSwingsOf`)
     */
    fractional_swings?: true;
    /** The checked Takt fallback, also passed to every replay of its windows. */
    equal_output_shares?: true;
    /**
     * Hold each output inserter whose hand its machine fills only after the window it gets otherwise to its planned hand
     * alone, from the window cycle's start until the hand is full, and run the chest-fed inputs of its machine that one
     * window cannot feed on their latch alone (`EnableControlFactory`): asked for by the second planning run of
     * `unclockedRun` only, where the first falls short. Such a run also counts its output over its warm-up's repeat
     * (`BuildRun.late_output_hands_check`).
     */
    fill_late_output_hands?: true;
    /** Logger for output messages (defaults to console) */
    logger?: Logger;
    /**
     * Start as the staged scaffold of the game does: the belts are full (they always are), and the machines, the
     * buffers and the hands are empty when the clock starts at its tick 0, with no free run before it. A build that
     * makes its own ingredient is given `overrides.kick_start_items` of it, once. For a run on clock windows (default
     * false: the planning run is not on a clock, and starts from the build filled until its output is blocked).
     */
    cold_start?: boolean;
    /**
     * Start from the fill of the backpressure start (`overrides.judged_start`) rather than the cold start: the build is run
     * with the inserters and drills a clock holds off until the part nothing clocks has settled (`BackpressureFillStep`),
     * and the clock starts there. Set by `runBuild` for a run from a cold start, where the config asks for it and the run
     * judges a clock; a run that makes or tries windows keeps the cold start (`runsThatMakeWindows`).
     */
    fill_start?: true;
    /** In what order inserters that compete for one machine's product are updated where the turn rule cannot decide (default descending config ids) */
    competing_takers_order?: TakerOrder;
    /**
     * In what order the check of a clock has its window deciders built (default "built", as its blueprint has them),
     * which decides what an inserter does whose window opens with the window of the inserter that takes its machine's
     * products (see `deciderBuildOrder`). Read by the runs of a clock's windows (`runClockOnBuild`) only.
     */
    decider_order?: DeciderOrder;
    /** Start warmup with the output machines still output blocked, so the clock has to drain the surplus */
    keep_output_buffers?: boolean;
    /**
     * What machines hold when the clock starts, by entity id ("machine:4"), in place of what filling them left; every
     * inserter then starts with an empty hand. For starting a run in a state read off a recording of the game, to
     * see what the simulator makes of it (see simulateClockOnly).
     */
    start_stock?: Record<string, MachineStartStock>;
    /**
     * What inserters hold when the run starts, by entity id ("inserter:4"): the hand as a recording of the game has it at its first
     * sample, which `start_stock` would otherwise empty. An inserter not named starts with an empty hand; each hand starts idle.
     * Only a check of the simulator against a recording passes it (see simulateClockOnly): a generation never does.
     */
    start_hands?: Record<string, InserterHandContents>;
    /**
     * What containers hold when the run starts, by entity id ("chest:3") and item, in place of what filling the build left: a
     * recording of the game holds no container's contents, so a check of the simulator against one names them. Only such a
     * check passes it (see simulateClockOnly), with `start_stock`.
     */
    start_containers?: Record<string, ItemQuantity[]>;
    /** Initial lane phases for a simulation trial; transient stock state, separate from saved config geometry. */
    moving_pickup_phases?: MovingPickupPhases;
    /**
     * Run the output belt the config states (`output_belt`, crafting/output-belt-run.ts) in place of each drop tile's own lane,
     * from the run's start: a run of a clock's windows does (`runClockOnBuild`). A run of the copies puts it in with the lanes
     * they share (`installSharedLanes`) and never here.
     */
    output_belt?: boolean;
    /** End the observed fill at a whole window cycle. */
    align_fill?: boolean;
    /**
     * The copies of the build a run from a cold start (`cold_start`) holds besides the config's own (build-copies.ts): the
     * plan is made on the config, and each copy's inserters and drills run on the controls of the config's own
     */
    build_copies?: BuildCopies;
    /**
     * After the run, cut one supply of the build and give it back, several times over, and count what the build makes
     * once it is back (see disturbance-trial.ts). For a run on clock windows alone; nothing is cut in any other run.
     */
    disturbance_trial?: DisturbanceTrialOptions;
    /** Warmup length in simulation window cycles (default 10) */
    warmup_window_cycles?: number;
    /**
     * The window cycle of the run, when it is not the one the plan gives: a clock of whole ticks run on a plan of a window cycle
     * that is not whole, such as the clock of a fractional window cycle rounded down (the output it is to move a window cycle is
     * still the plan's). Its output is counted and its state compared by this window cycle.
     */
    window_cycle_ticks?: number;
    /**
     * Simulate and record this many window cycles instead of one (default 1). The histories then cover the longer run;
     * the output is judged over one window cycle, so it only means something at 1.
     */
    simulate_window_cycles?: number;
    /** Exact integer length of a physical counter observation, avoiding fractional-period multiplication noise. */
    observation_ticks?: number;
    /**
     * The clocks of the game run on through the start of the recorded run (`withEnableControls`); with this those of a
     * p/q-tick window cycle do too (`runThroughTicks`), not only those of a whole-tick
     * window cycle: set by a first check that observes a whole counter (trial.ts `firstClockSpan`), which then starts where
     * the warm-up left the counter instead of at a counter the recording restarts under a build the warm-up left
     * elsewhere (default false)
     */
    counter_runs_through?: boolean;
    /** Record the fuel each burner machine holds over the run (default false) */
    fuel_levels?: boolean;
    /**
     * Where a belt-fed inserter's pickup after a wait at its machine's output block is recorded
     * from (`PickupStartAtTheTake`): "take" (the default), the tick another inserter took the block down; "entry", the
     * tick it entered the pickup, as it is recorded for every other pickup. No other run reads it.
     */
    pickup_start?: PickupStart;
    /** Record what every machine and inserter holds after each tick of the run (default false) */
    machine_stock?: boolean;
    /** Ask the core for its raw transfer records too (`BuildRun.raw_transfers`), the log the final history is made from; it changes no run */
    raw_transfers?: true;
    /**
     * Leave out the state transitions, for a run whose callers read its final history but not its transitions (the Takt window
     * room step's recordings); its `state_transition_history` is not to be read. It changes no run
     */
    without_transitions?: true;
    /** Omit the output-line hand trace for a run whose caller does not read it. */
    without_output_lines?: true;
    /**
     * Whether the run records the transfers of its inserters and the transitions of its states (default true). A run
     * whose caller reads only what the machines and inserters held (`machine_stock`) and its stability check's chests
     * does not need them, and the histories of a long run are the largest part of what it keeps alive while it runs.
     * Off, the run's histories, and the transfer history the stability check counts exported lanes by, are empty.
     */
    record_histories?: boolean;
    /** With machine_stock: which series to record (default "full"; see `StockDetail`), for a run whose caller reads no more than that */
    stock_detail?: StockDetail;
    /**
     * Watch the recorded run for the simulation state repeating at a bin boundary, and stop it early when it does:
     * a build on fixed clocks repeats forever from a repeated state (see runner/steady-state.ts), so the bins
     * recorded to there say everything the full run would. The repeat is reported in `state_repeat`. Only read when
     * `simulate_window_cycles` is more than 1, and only on a build whose every control is a fixed clock (see
     * `provenRepeatBin`); any other run is never cut short.
     */
    detect_repeat?: boolean;
    certify_repeat?: true;
    observe_repeat_proof?: true;
    short_period?: true;
    /**
     * Sample the run at the listed window-cycle boundaries in increasing order. A stop index ends the
     * recorded span at that boundary. The stability check then observes the remaining repeat.
     */
    go_on_at?: { window_cycles: readonly number[]; stop_at: number | null };
    /** Detailed UI recording, requested separately from clock generation. */
    timeline_recording?: TimelineRecordingOptions;
    /**
     * Record the state the game would show for every entity over the run, for its timelines (default true). A check
     * run whose histories nobody reads leaves it out: working the state out for every entity every tick takes time.
     */
    factorio_states?: boolean;
}

/** Everything one run of a build yields, for the planning run to read its windows off and for a trial to judge */
export interface BuildRun extends RunOutputCycle, TransferPlan {
    /** The backpressure fill hit its cap in a run using orbit judging. */
    orbit_fill_failed?: true;
    final_hand_drops?: number;
    timetable?: InserterTimetableRecord[];
    /**
     * The ticks the clocks of the game have run when the recorded run starts, where they run through the warm-up
     * (`withEnableControls`): those of a whole-tick window cycle (`runThroughTicks`); a clock of p/q ticks starts again with the
     * recorded run, at 0, unless the run observes its whole counter (`counter_runs_through`).
     */
    clock_tick_at_start?: number;
    /**
     * Where `clock_tick_at_start` is set: whether every clock of the run ran on through the start of the recorded run, so
     * that the run's clocks stand at `clock_tick_at_start` plus the recorded tick throughout it; false where one started
     * again with it (a clock of p/q ticks, `runThroughTicks`)
     */
    every_clock_runs_through?: boolean;
    first_cycle_stability?: SimulationStabilityCheck;
    entity_registry: EntityRegistry;
    output_inserter_ids: Set<string>;
    swing_counts: EntityTransferCountMap;
    crafting_shares: Map<string, number>;
    always_enabled_by_config: Set<string>;
    /** The clocks of the inserters outside the plan (fuel and by-product), as the plan made them */
    inserter_clocks: Map<string, InserterClock>;
    /** The window cycle of the clock */
    duration: Duration;
    /** What was recorded: `simulate_window_cycles` window cycles, or less when `detect_repeat` ended the run at a repeat */
    recorded_duration: Duration;
    /** The ticks the run was given: the warm-up and the recorded window cycles (a run that ended at a repeat took fewer) */
    ticks_simulated: number;
    /** The repeat that ended the recorded run early, when `detect_repeat` found one */
    state_repeat?: StateRepeat;
    repeat_proof?: import("../proof-ledger").RepeatProof;
    /** The transfers of the recorded run, as the windows of the plan are read off them */
    final_history: InventoryTransferHistory;
    /** The state transitions of the recorded run, sealed when it ended */
    state_transition_history: CompactStateTransitionHistory;
    fuel_levels: FuelLevelSeries[] | undefined;
    machine_stock: StockRecording | undefined;
    /** With raw_transfers: each inserter's transfer records as the core logged them, by entity id, in the order they were made */
    raw_transfers?: ReadonlyMap<string, RawTransferRecord[]>;
    /** With machine_stock, the target items dropped on the recording's first executed tick. */
    output_dropped_at_first_tick?: number;
    timeline_recording?: TimelineRecording;
    /** What the run moved against what the plan expects */
    stability_check: SimulationStabilityCheck;
    total_expected_output: number;
    used_terminal_swing_count: number;
    /** What the build made after each trial of the loss, when one was asked for */
    disturbance_trial: LossOutcome | undefined;
    /** The pickups whose start was recorded from the take that freed them (`PickupStartAtTheTake`) */
    pickups_from_the_take: number;
    /**
     * The output inserters of the plan whose hand their machine fills only after the window they get otherwise, by entity id
     * (`EnableControlFactory.late_output_hands`): empty in a run where the plan's controls do not hold them
     */
    late_output_hands: ReadonlySet<string>;
    /** With `fill_late_output_hands`: whether the run moves its output over the repeat its warm-up proved (`lateOutputHandsCheckOf`) */
    late_output_hands_check?: LateOutputHandsCheck;
}

/**
 * Runs a build: the machines are filled until their output is blocked (the prepare step), the crafting cycle is
 * planned on what they made, the output machines are emptied (or, for a cold start, the build is made anew with
 * nothing in it), the build is warmed up and then run for the window cycle of the plan with every transfer and state
 * recorded, its output is counted against the plan's, and, when asked, the backpressure losses are tried from where
 * it ended. Every inserter runs as its enable control says: the plan's
 * controls in a planning run, the clock windows alone in a trial (see `runClockOnBuild`).
 *
 * A long run that the generation in progress has made before, with this config and these options, is not made again
 * (see `RunMemo`).
 */
export function runBuild(config: Config, asked: RunOptions): BuildRun {
    return runBuildFrom(config, seamOptionsOf(config, asked));
}

let shared_preflight: { checked?: string | null } | undefined;

/** Share the first ordinary run's warm preflight with the short planner for the same build. */
export function withSharedRunPreflight<T>(run: () => T): T {
    const previous = shared_preflight;
    shared_preflight = {};
    try {
        return run();
    } finally {
        shared_preflight = previous;
    }
}

function warmPreflightKey(config: Config): string | null {
    // Deriving enable windows affects planning only. Check the rest of the config by value.
    const { derive_clock_windows, ...overrides } = config.overrides ?? {};
    return canonicalKey([FactorioDataService.dataRevision, { ...config, overrides }]);
}

export function checkShortPeriodPreflight(config: Config, logger: Logger): void {
    const checked = shared_preflight?.checked;
    if (typeof checked === "string" && checked === warmPreflightKey(config)) return;
    assertTheRunChecks(config, { logger });
}

function runBuildFrom(configuration: Config, options: RunOptions): BuildRun {
    const memo = currentRunMemo();
    // A memo hit returns the saved run before dispatching another native request.
    const kept = memo !== undefined && RunMemo.accepts(options);
    // where the memo may keep the run (by its ticks), the backend makes it whole at once only where the config's histories
    // are asked at once (run-backend.ts `historiesAskedAtOnce`); a kept unread run asks them when a later caller reads them
    const made = () => {
        // Preflight retains the generator's validation order before sending the request.
        assertTheRunChecks(configuration, options);
        if (shared_preflight !== undefined && shared_preflight.checked === undefined
            && options.cold_start !== true && options.short_period !== true) {
            shared_preflight.checked = warmPreflightKey(configuration);
        }
        return backendRun(configuration, options, RUN_DERIVATIONS,
            kept ? (ticks: number) => ticks >= memo!.min_ticks && ticks <= memo!.max_ticks : undefined);
    };
    if (memo === undefined || !kept) return made();
    // a run the memo hands out again simulates no tick: the tick ledger counts it as a run asked and not made
    const hits_before = memo.hits;
    const run = memo.run(configuration, options, made);
    if (memo.hits > hits_before) countRunMemoHit();
    return run;
}

/**
 * Preserve the generator's validation order and user-facing diagnostics before native simulation.
 * Callers can change a config in place, so the target and its outputs are checked each time.
 */
function assertTheRunChecks(config: Config, options: Pick<RunOptions, "cold_start" | "logger">): void {
    assertOutputTransferGenerationSupported(config);
    assertInserterCoverage(config);
    validateCopies(config);
    assertFlowAlongCopySpacing(config);
    assertFeasible(config);
    const registry = createEntityRegistryFromConfig(config);
    const outputs = outputsOfBuild(config, registry);
    if (options.cold_start !== true) {
        for (const drill of config.drills?.configs ?? []) {
            const mode = drill.overrides?.enable_control?.mode ?? "AUTO";
            if (mode !== "AUTO" || drill.target.type !== "machine") continue;
            const sink = registry.getEntityByIdOrThrow(EntityId.forMachine(drill.target.id));
            const source = registry.getEntityByIdOrThrow(EntityId.forDrill(drill.id));
            if (Entity.isMachine(sink) && Entity.isDrill(source)) sink.getInsertableInputOrThrow(source.item.name);
        }
    }
    if (outputs.target_production_rate.counts === "destroyed") {
        assertSeparateResultHands(outputs.output_machines, registry, options.logger);
    }
}

/** What the run backend's result builder takes from this module (plan/core-result.ts), read when a run is made */
const RUN_DERIVATIONS = {
    alwaysEnabledByConfig: (config: Config) => alwaysEnabledByConfig(config),
    setFractionalStart: (output_cycle_plan: OutputCyclePlan, start: Fraction) => setFractionalStart(output_cycle_plan, start),
};

const sampled_options = new Set(["cold_start", "fill_start", "output_belt", "window_cycle_ticks", "factorio_states", "fractional_swings", "orbit_judging"]);

type RunStart = (cycles?: number) => BuildRun;

function runStart(configuration: Config, options: RunOptions, cycles?: number): BuildRun {
    return runBuildFrom(configuration, cycles === undefined ? options : { ...options, simulate_window_cycles: cycles });
}

function measureStartWork<T>(configuration: Config, options: RunOptions, logger: Logger, check: (run: RunStart) => T) {
    let error_logged = false;
    let requested = 0;
    const logged: Logger = {
        log: logger.log.bind(logger), warn: logger.warn.bind(logger), debug: logger.debug.bind(logger),
        error(message) { error_logged = true; logger.error(message); },
    };
    const { result, ticks } = withSampledRunWork(() => check(cycles => {
        const answer = runStart(configuration, { ...options, logger: logged }, cycles);
        requested += answer.ticks_simulated;
        return answer;
    }));
    return { result, ticks, requested, error_logged };
}

/** Keep the answer a caller actually reads, after its complete cold-start check has run. */
export function measureShortStart<T extends number | SimulationStabilityCheck>(memo: ShortStartMemo<T>,
    configuration: Config, options: RunOptions, audit: unknown, check: (run: RunStart) => T,
    hit: () => void = countRunMemoHit): T {
    const eager = () => check(cycles => runStart(configuration, options, cycles));
    const { logger, ...read } = options;
    // the maker log and its ledger read the run and change none of it: a check kept here is handed out with them on too
    if (options.cold_start !== true || logger === undefined || fillsAreObserved()) return eager();
    const key = shortStartKey(configuration, read, audit, FactorioDataService.dataRevision);
    if (key === null) return eager();
    const saved = memo.get(key);
    if (saved !== undefined) {
        hit();
        return saved;
    }
    const { result, ticks, requested, error_logged } = measureStartWork(configuration, options, logger, check);
    // The native cache may already have answered this check without stepping. Its completed answer is still eligible.
    if (!error_logged && shortSampledStart(requested, ticks, true)) {
        memo.save(key, result);
    }
    return result;
}

/** The output-only answer of a sampled main-counter start. Its caller has already quieted the trial logger. */
export function measureSampledStart(configuration: Config, asked: RunOptions, start: SampledStart): SimulationStabilityCheck {
    const options = seamOptionsOf(configuration, asked);
    const eager = () => trialRunOf(runBuildFrom(configuration, options)).stability_check;
    const memo = currentRunMemo();
    if (memo?.sampled_starts === undefined || memo.min_ticks !== RUN_MEMO_MIN_TICKS || fillsAreObserved()
        || !RunMemo.accepts(options) || options.cold_start !== true) return eager();
    const { logger, ...read } = options;
    if (logger === undefined || !Object.keys(read).every(key => sampled_options.has(key))) return eager();
    const input = sampledStartInputs(start, configuration, read);
    const key = input === null ? null : canonicalKey(input);
    if (key === null || key.length > MAX_SAMPLED_START_KEY_CHARACTERS) return eager();
    if (!start.save) return memo.sampled_starts.get(start.owner, key) ?? eager();

    const prior_hits = memo.hits;
    const { result, ticks, requested, error_logged } = measureStartWork(configuration, options, logger,
        run => trialRunOf(run()).stability_check);
    if (!error_logged && prior_hits === memo.hits && shortSampledStart(requested, ticks)) {
        memo.sampled_starts.save(start.owner, key, result);
    }
    return result;
}

/**
 * The options a run is made with: a run from a cold start is made from the fill unless `overrides.judged_start` asks for
 * the cold start (`judgedStartOf`), where the run judges a clock. A run that makes or tries windows (`runsThatMakeWindows`) keeps the cold start: its
 * windows are the ones the clock-only runs of the cold start are judged on. The start is in the options, so the run memo
 * keeps the two apart.
 */
function withTheStartOf(config: Config, options: RunOptions): RunOptions {
    if (options.cold_start !== true || options.fill_start === true || judgedStartOf(config.overrides) !== "backpressure" || runsThatMakeWindows()) return options;
    return { ...options, fill_start: true };
}

/** Apply run policy before memoization, including for callers that prefetch at the seam. */
let shortPeriodPlan = false;

export function withShortPeriodPlan<T>(run: () => T): T {
    const prior = shortPeriodPlan;
    shortPeriodPlan = true;
    try {
        return run();
    } finally {
        shortPeriodPlan = prior;
    }
}

export function seamOptionsOf(config: Config, asked: RunOptions): RunOptions {
    const options = withTheStartOf(config, shortPeriodPlan ? { ...asked, short_period: true } : asked);
    if (!(options.orbit_judging ?? orbitJudgingOn())) return options;
    return { ...options, orbit_judging: true, ...(runsThatMakeWindows(true) && { warmup_window_cycles: DEFAULT_WARMUP_WINDOW_CYCLES }) };
}

export const DEFAULT_WARMUP_WINDOW_CYCLES = 10;

/**
 * The simulation state at a bin boundary of the recorded run came up at an earlier boundary. The build is on fixed
 * clocks and every clock stands at the same place at each boundary, so the run repeats the bins between the two
 * boundaries forever: what they hold is a proof of what the build does for good, not a sample of it.
 */
export interface StateRepeat {
    /** Whole ticks in a bin: the window cycle, the whole-tick repeat of a fractional one, or their merge with own clocks */
    bin_ticks: number;
    /** Clock window cycles in a bin */
    window_cycles_per_bin: number;
    /** The boundary whose state came up again, in bins from the start of the recorded run */
    from_bin: number;
    /** Bins from `from_bin` to the next repeated state. */
    cycle_bins: number;
    /** Numeric margin and observed drift supporting this repeat, where a certificate was requested. */
    certification?: RepeatCertificate;
}

export interface RepeatCertificate {
    first_bin: number;
    closing_bin: number;
    repeat_ticks: number;
    observed_repeats: number;
    epsilon: number;
    drift_per_repeat: number;
    margin: number | null;
    margin_below: number | null;
    margin_above: number | null;
    ulp_per_repeat: number;
    safe_repeats: number | null;
    safe_ticks: number | null;
    safe_ticks_two_sided: number | null;
    safe_ticks_strict: number | null;
}

/** What a planning run with its late output hands filled moved over the repeat its warm-up proved (`lateOutputHandsCheckOf`) */
export interface LateOutputHandsCheck {
    /** The window cycles the warm-up's state repeats over; undefined where it proved no repeat */
    repeat_window_cycles: number | undefined;
    /** What the output inserters dropped over those window cycles; undefined where they were not counted */
    output_items: number | undefined;
    /** What they are planned to drop over them */
    expected_items: number | undefined;
    /** Whether the run moves its output over the repeat: the plan is kept only then */
    holds: boolean;
}

/**
 * What a trial of a clock yields: the clock-only run of a build, as its blueprint runs it, with what it moved and
 * what was recorded of it. It plans nothing of its own and exports nothing.
 */
export interface TrialRun {
    every_clock_runs_through?: boolean;
    first_cycle_stability?: SimulationStabilityCheck;
    timetable?: InserterTimetableRecord[];
    /** The ticks the clocks of the game have run when the recorded run starts, where they run through the warm-up (`BuildRun`) */
    clock_tick_at_start?: number;
    /** On-demand timeline detail; absent from normal generation runs. */
    timeline_recording?: TimelineRecording;
    /** What the run moved against what the plan expects */
    stability_check: SimulationStabilityCheck;
    simulation_duration: Duration;
    transfer_history: InventoryTransferHistory;
    serializable_transfer_history: SerializableTransferHistory;
    /** The state transitions of the run, sealed: the same object for every trial of the run */
    serializable_state_transition_history: CompactStateTransitionHistory;
    /** Insertion limits, crafting time and output per craft of every machine */
    machine_facts: MachineFactsEntry[];
    /** With the fuel_levels option: the fuel each burner machine held over the run */
    fuel_levels?: FuelLevelSeries[];
    /** With the machine_stock option: what every machine and inserter held after each tick of the run */
    machine_stock?: StockRecording;
    /** With the disturbance_trial option: what the build made after each trial of the loss */
    disturbance_trial?: LossOutcome;
    /** With the detect_repeat option: the repeat that ended the recorded run early, when one was found */
    state_repeat?: StateRepeat;
    repeat_proof?: import("../proof-ledger").RepeatProof;
}

/** The facts of every machine of a context, in its order: each machine's traits are built once, from the configuration it keeps, and projected */
function machineFactsOfRegistry(registry: EntityRegistry): MachineFactsEntry[] {
    return registry.getAll().filter(Entity.isMachine).map(machine => ({
        entity_id: machine.entity_id.id,
        facts: machineFactsOfEntity(machine),
    }));
}

export function trialRunOf(run: BuildRun): TrialRun {
    let serialized: SerializableTransferHistory | undefined;
    return withOutputLinesOfRun({
        ...(run.clock_tick_at_start !== undefined && { clock_tick_at_start: run.clock_tick_at_start }),
        ...(run.every_clock_runs_through !== undefined && { every_clock_runs_through: run.every_clock_runs_through }),
        ...(run.first_cycle_stability !== undefined && { first_cycle_stability: run.first_cycle_stability }),
        timeline_recording: run.timeline_recording,
        state_repeat: run.state_repeat,
        ...(run.repeat_proof !== undefined && { repeat_proof: run.repeat_proof }),
        stability_check: run.stability_check,
        simulation_duration: run.duration,
        get transfer_history() { return run.final_history; },
        get serializable_transfer_history() {
            return serialized ??= serializeTransferHistory(run.final_history, run.entity_registry, run.recorded_duration.ticks);
        },
        get serializable_state_transition_history() { return run.state_transition_history; },
        machine_facts: machineFactsOfRegistry(run.entity_registry),
        fuel_levels: run.fuel_levels,
        machine_stock: run.machine_stock,
        ...(run.timetable && { timetable: run.timetable }),
        disturbance_trial: run.disturbance_trial,
    }, outputLinesOfRun(run));
}

/** The options of GenerateClockOptions the planning run itself reads, and where its led pickups count from (see `RunOptions`) */
type UnclockedRunOptions = Pick<GenerateClockOptions, "logger" | "factorio_states" | "fractional_swings">
    & Pick<RunOptions, "equal_output_shares"> & { pickup_start?: PickupStart; final_hand_drops?: string };

/** A transfer as the core records it: when its swing back ends (`end`, a tick of the recorded run), with the amount it took */
export interface RawTransferRecord {
    item: ItemRef;
    start: number;
    end: number;
    amount: number;
}

/** The planning run of a build, with what a clock and its export read off it */
export interface UnclockedRun {
    config: Config;
    logger: Logger;
    run: BuildRun;
    /** The windows read off the planning run, before any room is added to them (see `clockOfPlan`) */
    unslacked_windows: Map<string, OpenRange[]>;
    /**
     * The items each inserter or drill moves, by entity id: they keep the inserters outside the plan (a fuel or by-product
     * inserter) with identical windows from being deduplicated into one combinator when they carry different items.
     */
    item_names: Map<string, ItemRef[]>;
    /** The EntityId of every entity, the history's own where it has one: the blueprint looks up swing counts by EntityId identity */
    entity_ids: Map<string, EntityId>;
    /** The options the kept planning run was made with, to run the same planning again over more window cycles */
    planning_inputs?: RunOptions;
}

/**
 * Plans a clock for a configuration: the build is run with each inserter waiting on its machine's inventory (see
 * `runBuild`), and each inserter's windows are the ticks it moved items. Nothing is checked and nothing is exported
 * here: the clock of the plan is `clockOfPlan`, its check and export `checkedClock`.
 */
export function unclockedRun(config: Config, options: UnclockedRunOptions = {}): UnclockedRun {
    const logger = options.logger ?? defaultLogger;
    const asked: RunOptions = { ...(options.final_hand_drops && { final_hand_drops: options.final_hand_drops }), logger, factorio_states: options.factorio_states,
        ...(options.fractional_swings === true && { fractional_swings: true }),
        ...(options.equal_output_shares === true && { equal_output_shares: true }),
        ...(options.pickup_start !== undefined && { pickup_start: options.pickup_start }) };
    const first = withTickPurpose("planning", () => runBuild(config, asked));
    const run = withTickPurpose("planning", () => withLateOutputHandsFilled(config, asked, first, logger));
    const planning_inputs: RunOptions = run === first ? asked : { ...asked, fill_late_output_hands: true };
    // Throws LaneCapacityError if one unit asks a belt lane for more than it carries; after the run, so the planner's
    // own refusal of the target comes first
    assertLaneCapacity(config, usesEqualOutputShares(run.output_cycle_plan) ? run.output_cycle_plan : undefined);
    const { entity_registry, final_history, always_enabled_by_config } = run;
    const unslacked_windows = windowsFromHistory(final_history, entity_registry, always_enabled_by_config);
    const entity_ids = new Map(entity_registry.getAll().map(entity => [entity.entity_id.id, entity.entity_id]));
    for (const entity_id of final_history.getAllTransfers().keys()) {
        // the blueprint looks up swing counts by EntityId identity, so prefer the history's own keys
        entity_ids.set(entity_id.id, entity_id);
    }
    // item names keep inserters outside the plan with identical windows from being deduplicated into one combinator
    const item_names = new Map(Array.from(final_history.entries(), ([entity_id, transfers]) =>
        [entity_id.id, Array.from(new ItemSet(transfers.map(t => t.item_name))).sort(compareItems)] as const
    ));
    // an inserter with a clock of its own takes the items it carries from the inserter: its transfers are not always in
    // the history, and its own name would keep inserters with the same windows from being merged into one combinator
    for (const inserter of [
        ...fuelOnlyInserters(entity_registry),
        ...byProductOnlyInserters(entity_registry),
    ]) {
        item_names.set(inserter.entity_id.id, Array.from(inserter.filtered_items).sort(compareItems));
    }
    const trial_config = withTrialWiring(config, (windows, clocks) => {
        const { output_cycle_plan, entity_registry } = run;
        const names = (id: EntityId) => namesWindowInserters(id, output_cycle_plan, clocks, entity_registry);
        if (Array.from(windows.keys()).every(key => names(entity_ids.get(key)!))) {
            return undefined;
        }
        const history = windowTransferHistory(windows, entity_ids, clocks, item_names);
        const wired = new Set(Array.from(history.getAllTransfers().keys()).filter(names)
            .flatMap(id => [id, ...(history.merged_entities.get(id.id) ?? [])]).map(id => id.id));
        for (const [id, clock] of clocks) if (clock.own_clock) wired.add(id);
        return wired;
    });
    return { config: trial_config, logger, run, unslacked_windows, item_names, entity_ids, planning_inputs };
}

/**
 * The plan of a build whose planning run falls short of its output while an output inserter's hand is filled only after
 * the window it gets (`EnableControlFactory.late_output_hands`), made once more with such inserters held to their
 * planned hand alone from the window cycle's start, and the chest-fed inputs of their machines that one window cannot feed
 * on their latch alone (`fill_late_output_hands`): kept where it moves its output over the repeat its warm-up proved
 * (`LateOutputHandsCheck`), else the first plan stands. A plan that moves its output is never made again.
 */
function withLateOutputHandsFilled(config: Config, asked: RunOptions, run: BuildRun, logger: Logger): BuildRun {
    const short = (check: SimulationStabilityCheck) => check.actual_output_items < check.expected_output_items;
    if (run.late_output_hands.size === 0 || !short(run.stability_check)) {
        return run;
    }
    const filled = runBuild(config, { ...asked, fill_late_output_hands: true });
    const check = filled.late_output_hands_check;
    const kept = check?.holds === true;
    const over_repeat = check?.output_items === undefined
        ? `no repeat counted (window cycles of the repeat: ${check?.repeat_window_cycles ?? "none proved"})`
        : `${check.output_items} of ${check.expected_items} over a repeat of ${check.repeat_window_cycles} window cycles`;
    logger.log(`Planning run: ${run.stability_check.actual_output_items} of ${run.stability_check.expected_output_items} with the hands of `
        + `${Array.from(run.late_output_hands).join(", ")} filled after their windows; planned again with those hands filled from the window `
        + `cycle's start: ${over_repeat}, ${kept ? "kept" : "not kept"}`);
    return kept ? filled : run;
}

/** The clock of a plan: the plan's windows with the room they get, and the belt that makes it for */
export interface PlannedClock {
    windows: Map<string, OpenRange[]>;
    /** The belt the clock is made for; null when no inserter with windows picks up from a belt */
    belt: ClockBelt | null;
    /**
     * The room for one more hand of every inserter that picks up from a belt (see laneHandRoomTicks), added after its
     * windows or inside them already, and given to windows made anew from a run of the build (observed windows);
     * empty when the clock goes without
     */
    lane_hand_room: Map<string, number>;
    /** Ticks added to each window of an inserter that takes fuel off a belt as well as an ingredient (see fuelRoomTicks) */
    fuel_hand_room: Map<string, number>;
    /** A clock-only check already run on exactly `windows` (by the room's trial), which checkedClock reuses */
    as_built_run: AsBuiltRun | null;
    /** The groups that take turns in the windows, which the blueprint lays its combinators out by; absent where the windows are not in groups */
    turns?: TurnGroup[];
    /** The room of the windows that carry a random amount, where there are any (see randomAmountMargins) */
    random_margins?: { windows: RandomAmountMargin[]; crafting: CraftingMargin[] };
}

/**
 * The windows of the plan with the room a clock gets: room for one more hand on a belt as the option asks
 * (`lane_hand_room`: the trial keeps it unless the clock-only check gets worse with it, which costs a check), room for
 * a hand of fuel where asked for, and on a lane with backpressure as long as a hand takes. The belt the clock
 * is made for is read off the config's lanes.
 */
export function clockOfPlan(plan: UnclockedRun, options: Pick<GenerateClockOptions, "lane_hand_room" | "fuel_hand_room"> = {},
    roomCandidateQualifies?: (windows: Map<string, OpenRange[]>) => boolean): PlannedClock {
    return clockOfWindows(plan, plan.unslacked_windows, options, roomCandidateQualifies);
}

/**
 * The room for one more hand of each inserter with windows that picks up from a belt, where every one of its windows
 * read off the planning run stays open at least the room's ticks after the last pickup in it ends: the late hand the
 * room is there for then fills inside the window, and the ticks added after it would only let the arm, back from its
 * last drop, start a hand the plan does not have. Null where a window does not.
 *
 * A belt-fed window ends a rotation before its last hand's arm is back at the belt (`windowsFromHistory`), and the hand
 * took its last stack a rotation, a drop and a tick before that: the window stays open its rotation, its drop and a tick
 * after its last pickup, whatever the pickup took. A window none of whose hands start in it holds nothing known.
 */
export function handRoomInsideWindows(plan: UnclockedRun): Map<string, number> | null {
    const { run: { entity_registry, final_history }, unslacked_windows } = plan;
    const room = laneHandRoomTicks(entity_registry);
    const transfers = new Map(Array.from(final_history.entries(), ([id, it]) => [id.id, it] as const));
    const inside = new Map<string, number>();
    for (const [id, ranges] of unslacked_windows) {
        const ticks = room.get(id) ?? 0;
        if (ranges.length === 0 || ticks === 0) continue;
        const inserter = entity_registry.getAll().find(entity => entity.entity_id.id === id);
        if (inserter === undefined || !Entity.isInserter(inserter)) return null;
        const rotation = inserter.animation.rotation.ticks, drop = inserter.animation.drop.ticks;
        const hands = transfers.get(id) ?? [];
        for (const range of ranges) {
            const own = hands.filter(hand => hand.pickup_tick_before_run === undefined
                && hand.tick_range.start_inclusive >= range.start_inclusive && hand.tick_range.start_inclusive <= range.end_inclusive);
            if (own.length === 0) return null;
            const last_pickup = Math.max(...own.map(hand => hand.tick_range.end_inclusive - 2 * rotation - drop - 1));
            if (range.end_inclusive - last_pickup < ticks) return null;
        }
        inside.set(id, ticks);
    }
    return inside.size > 0 ? inside : null;
}

/**
 * The clock of windows made for a plan, with the room a clock gets (see `clockOfPlan`): the windows read off the planning
 * run, or windows made for its plan another way (by arithmetic, batched-arithmetic.ts)
 */
export function clockOfWindows(
    plan: UnclockedRun,
    unslacked_windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "lane_hand_room" | "fuel_hand_room"> = {},
    roomCandidateQualifies?: (windows: Map<string, OpenRange[]>) => boolean,
): PlannedClock {
    const { config, logger, run: { entity_registry, duration, total_expected_output } } = plan;
    const window_cycle = duration.exact_ticks ?? duration.ticks;
    const full_lane_hand_room = laneHandRoomTicks(entity_registry);
    // on a window cycle of part ticks the room is added only where the clock does not hold without it, asked for always or not
    const asked = options.lane_hand_room ?? "trial";
    const mode = asked === "always" && !Number.isInteger(duration.ticks) ? "trial" : asked;
    // the room the planning run's windows hold already, after the last pickup of each: none is added to them
    const inside = mode === "inside" && unslacked_windows === plan.unslacked_windows ? handRoomInsideWindows(plan) : null;
    if (mode === "inside" && inside === null) {
        throw new Error("room for one hand inside the enable windows is only for the unclocked run's enable windows that hold it");
    }
    // the room a clock made again for its fuel gets (fuelRoomTicks): a hand of fuel's, or the delayed hand's on top of
    // the room for one hand
    const fuel_hand_room = options.fuel_hand_room && Number.isInteger(duration.ticks)
        ? new Map(Array.from(fuelRoomTicks(entity_registry))
            .filter(([key]) => (unslacked_windows.get(key)?.length ?? 0) > 0))
        : new Map<string, number>();
    // where a lane has backpressure every window of an inserter that takes from it lasts as long as a hand takes from the
    // lanes at rest at the belt's speed, and the room for one more hand is added after that.
    const backpressure_hand_ticks = backpressureHandTicks(entity_registry);
    const with_hand_room = withWindowsAtLeast(withWindowsLengthened(unslacked_windows, fuel_hand_room, window_cycle), backpressure_hand_ticks, window_cycle);
    const cargo_windows = cargoWindows(config, entity_registry, duration.ticks);
    const base_windows = cargo_windows.size === 0 ? with_hand_room : new Map([...with_hand_room, ...cargo_windows]);
    for (const id of cargo_windows.keys()) full_lane_hand_room.delete(id);
    const trial = mode === "trial" ? decideRoom() : null;
    function decideRoom() {
        // A draft can use the usual comparison only with windows that have passed their physical screen.
        if (roomCandidateQualifies !== undefined && Array.from(full_lane_hand_room.values()).some(ticks => ticks !== 0)) {
            const with_room = withWindowsLengthened(base_windows, full_lane_hand_room, window_cycle);
            if (!roomCandidateQualifies(with_room)) return { helps: false, verified: null };
            if (!roomCandidateQualifies(base_windows)) return { helps: true, verified: null };
        }
        return laneHandRoomTrial(config, base_windows, full_lane_hand_room, duration.ticks, total_expected_output, logger,
            fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks));
    }
    const use_lane_hand_room = mode === "always" || (trial !== null && trial.helps);
    const added = use_lane_hand_room ? full_lane_hand_room : new Map<string, number>();
    const belt = clockBeltOf(config, entity_registry, cargo_windows.size === 0 ? unslacked_windows : base_windows);
    // the trial already checked the windows with the room: its run is handed over, with the exact map it ran on
    const verified = use_lane_hand_room ? trial?.verified ?? null : null;
    const windows = verified !== null ? verified.windows : withWindowsLengthened(base_windows, added, window_cycle);
    // the room the windows have, added after them or inside them already
    const lane_hand_room = inside ?? added;
    // the windows that carry a result that comes by chance get room for its spread (a target that counts an item destroyed)
    const room = withRoomForRandomAmounts(plan, windows);
    return { windows: room.windows, belt, lane_hand_room, fuel_hand_room,
        as_built_run: room.windows === windows ? verified?.run ?? null : null,
        ...(room.random_margins !== undefined && { random_margins: room.random_margins }) };
}

/**
 * The belt a clock of the config is made for: backed up where every input lane is a dead end, else moving; null when no
 * inserter with windows picks up from a belt
 */
export function clockBeltOf(config: Config, entity_registry: ReadableEntityRegistry, windows: ReadonlyMap<string, OpenRange[]>): ClockBelt | null {
    const belt_fed = entity_registry.getAll().some(entity => Entity.isInserter(entity) && (windows.get(entity.entity_id.id)?.length ?? 0) > 0
        && Entity.isBelt(entity_registry.getEntityByIdOrThrow(entity.source.entity_id)));
    return !belt_fed ? null : everyInputLaneIsDeadEnd(config, laneFactsOfConfig(config)) ? { kind: "backed_up" } : { kind: "moving" };
}


/**
 * A clock's windows with room for the spread of the results that come by chance (see randomAmountMargins): the windows
 * of the inserters that take such a result out of where a machine places it are lengthened by whole swings where they
 * have less room than a window cycle gives over its mean in all but 1 in 740 window cycles (the binomial's quantile at
 * RANDOM_MARGIN_LEVEL). The same windows, and no margins, for any other build.
 */
export function withRoomForRandomAmounts(plan: UnclockedRun, windows: Map<string, OpenRange[]>): {
    windows: Map<string, OpenRange[]>;
    random_margins?: { windows: RandomAmountMargin[]; crafting: CraftingMargin[] };
} {
    const { logger, run: { output_cycle_plan, entity_registry, duration, recipe_lcm } } = plan;
    const margins = randomAmountMargins(output_cycle_plan, entity_registry, windows, duration.ticks, recipe_lcm);
    if (margins.margins.length === 0 && margins.crafting.length === 0) {
        return { windows };
    }
    const added = margins.margins.filter(it => it.added_hands > 0);
    for (const margin of added) {
        logger.log(`Machine ${margin.machine_id}: the enable windows of ${margin.inserter_ids.join(", ")} get ${margin.added_hands} hand(s) `
            + `of room each for ${itemLabel(margin.item)}: ${margin.room_items} over the ${margin.expected_items} a window cycle brings on average, `
            + `against ${margin.needed_items.toFixed(1)} needed`);
    }
    return { windows: added.length === 0 ? windows : margins.windows, random_margins: { windows: margins.margins, crafting: margins.crafting } };
}

/** What a clock's export carries beyond the plan and its windows */
interface ClockExportExtras {
    witness_program?: WitnessProgram;
    /**
     * The run whose histories the result carries, when it is not the planning run: observed windows are what the
     * inserters did in a trial of the clock, so that trial is the run shown
     */
    histories?: TrialRun;
    clock_only_run?: ClockOnlyRun;
    loop_windows?: BlueprintGenerationResult["loop_windows"];
    search?: SearchReport;
    derived_clock_windows?: TimeStudyWindowsReport;
    /** Item names for the blueprint in place of the plan's: identical windows and items share one combinator */
    item_names?: ReadonlyMap<string, ItemRef[]>;
    /** In place of the clock's: observed windows are what the inserters did, fuel hands included, so they have none */
    fuel_hand_room_ticks?: Record<string, number>;
    /** The inserters the strategy that made the windows left without one, with its reason */
    left_open?: ReadonlyMap<string, AlwaysOnReason>;
    /** A maker's check on the final counter windows and own clocks, before creating the blueprint. */
    validate_windows?: (windows: Map<string, OpenRange[]>, inserter_clocks: ReadonlyMap<string, InserterClock>) => void;
    /** Older tightening tasks send windows without a blueprint. Count their export using the confirmed wiring and fuel clocks. */
    count_baseline?: {
        windows: () => Map<string, OpenRange[]>;
        receive: (count: () => number) => void;
    };
}

export function clockWindowsForExport(plan: UnclockedRun, windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "fuel_consumption_view" | "modulo_blueprint">, report_drills = false) {
    const ticks = plan.run.duration.ticks;
    const chest_drill_clock = chestDrillWindows(plan.config, windows, ticks);
    if (report_drills) for (const drill of chest_drill_clock.drills) plan.logger.log(chestDrillClockLine(drill));
    const fuel = settledFuelClocks(plan, chest_drill_clock.windows, options);
    return { ...fuel, chest_drill_clock, clock_windows: withInserterClocks(chest_drill_clock.windows, fuel.inserter_clocks, ticks) };
}

type RebuiltClockBlueprints = Pick<BlueprintGenerationResult, "blueprint" | "schedule" | "modulo_blueprint" | "modulo_schedule">;

// Alternatives may add provenance by spreading a result. The blueprint keeps the export's inputs through those copies.
const windowExporters = new WeakMap<FactorioBlueprint, (windows: Map<string, OpenRange[]>) => RebuiltClockBlueprints>();

/** Rebuild the standard export of a whole-tick clock without planning the build again. */
export function rebuildWindowBlueprints(result: BlueprintGenerationResult,
    windows: Map<string, OpenRange[]>): RebuiltClockBlueprints | undefined {
    return windowExporters.get(result.blueprint)?.(windows);
}

/**
 * Exports a clock: its blueprints (plain, modulo and subtick where they apply), its fuel clocks and the view of the
 * fuel being consumed, with the plan, the histories and the checks of the result. The fuel clocks are settled before
 * the blueprint, which exports them.
 */
export function exportClock(
    plan: UnclockedRun,
    clock: PlannedClock,
    windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "fuel_consumption_view" | "modulo_blueprint"> = {},
    extras: ClockExportExtras = {},
): BlueprintGenerationResult {
    const { entity_ids } = plan;
    const {
        entity_registry, target_production_rate, output_cycle_plan, recipe_lcm, computed_lcm, serializable_transfer_plan,
        duration, recorded_duration, final_history, state_transition_history, stability_check, used_terminal_swing_count,
    } = plan.run;
    // the windows of the drills into chests, from their takers' as the clock-only check made them (see runAsBuiltCheck)
    const { chest_drill_clock, inserter_clocks, fuel_plan, fuel_consumption_view, clock_windows } = clockWindowsForExport(plan, windows, options, true);
    windows = chest_drill_clock.windows;
    const item_names = new Map(plan.item_names);
    for (const [key, name] of extras.item_names ?? []) {
        item_names.set(key, name);
    }
    const subtick_clock = subtickClockForWindowCycle(duration.ticks, duration.exact_ticks);

    extras.validate_windows?.(clock_windows, inserter_clocks);
    // phase 1 of the router: the route of every inserter and drill, whose Lefts are the clock's reasons (enable-control-router.ts)
    const always_on_reasons = alwaysOnReasonsOf(classifyEntities(entity_registry, {
        has_windows: id => clock_windows.has(id),
        inserter_clock: id => inserter_clocks.get(id),
        chest_drills: chest_drill_clock.drills,
        clocked_by_config: clockedByConfig(plan.config),
        override: plan.run.always_enabled_by_config,
        left_open: extras.left_open ?? new Map(),
        swung: new Set(Array.from(final_history.entries()).filter(([, transfers]) => transfers.length > 0).map(([entity_id]) => entity_id.id)),
    }));

    const turns = clock.turns;
    const allow_modulo = options.modulo_blueprint !== false;
    const historyForWindows = (all_windows: Map<string, OpenRange[]>): WindowTransferHistory => {
        const clocked = withInserterClocks(all_windows, inserter_clocks, duration.ticks);
        // An unwired arm keeps its windows for the router, but cannot share an exported decider.
        const scheduled = new Map(Array.from(clocked).filter(([key]) => {
            const id = entity_ids.get(key)!;
            return EntityId.isDrill(id) || namesWindowInserters(id, output_cycle_plan, inserter_clocks, entity_registry);
        }));
        return windowTransferHistory(scheduled, entity_ids, inserter_clocks, item_names);
    };
    const blueprintForHistory = (history: WindowTransferHistory, subtick_clock?: SubtickClock, use_modulo = false): SignalPerInserterBlueprint =>
        createSignalPerInserterBlueprint(
            target_production_rate.machine_production_rate.item,
            output_cycle_plan,
            duration,
            recipe_lcm,
            history,
            entity_registry,
            subtick_clock,
            use_modulo,
            inserter_clocks,
            turns,
        );
    const moduloBlueprintFor = (history: WindowTransferHistory) => {
        if (!allow_modulo) {
            return undefined;
        }
        const exported = blueprintForHistory(history, undefined, true);
        // only worth offering when a window repeats within the window cycle: a fuel clock alone is a modulo of the clock too
        return exported.modulo ? exported : undefined;
    };
    const subtickClockFor = (history: WindowTransferHistory) => {
        if (!subtick_clock) {
            return undefined;
        }
        const { blueprint, schedule } = blueprintForHistory(history, subtick_clock);
        return { clock: subtick_clock, blueprint, schedule };
    };

    const program = extras.witness_program;
    const compact = program === undefined || inserter_clocks.size > 0 || chest_drill_clock.drills.length > 0
        ? null : createWitnessBlueprint(program, target_production_rate.machine_production_rate.item, output_cycle_plan, entity_registry);
    if (program !== undefined && compact === null) {
        const cause = "The supply windows could not be exported with the clock.";
        throw new CodedError(cause, reasonOf("takt_witness_unproved", { cause }));
    }
    const history = compact === null ? historyForWindows(windows) : undefined;
    const { blueprint, schedule } = compact ?? blueprintForHistory(history!);
    const modulo = history === undefined ? undefined : moduloBlueprintFor(history);
    if (compact === null && schedule.inserter_combinators.length > 1
        && Number.isInteger(duration.ticks) && (duration.exact_ticks?.denominator ?? 1) === 1
        && fuel_plan === undefined && chest_drill_clock.drills.length === 0 && clock.random_margins === undefined) {
        const validate = extras.validate_windows;
        windowExporters.set(blueprint, edited => {
            validate?.(edited, inserter_clocks);
            const history = historyForWindows(edited);
            const { blueprint, schedule } = blueprintForHistory(history);
            const modulo = moduloBlueprintFor(history);
            return { blueprint, schedule, modulo_blueprint: modulo?.blueprint, modulo_schedule: modulo?.schedule };
        });
    }
    const splitter_route_note = splitterRouteNoteOf(plan.config);
    const baseline = extras.count_baseline;
    if (baseline !== undefined && history !== undefined) {
        baseline.receive(() => {
            const transfers = historyForWindows(baseline.windows()).getAllTransfers();
            // The plain export supplies the shared clock, filter, lock and fuel circuitry. The window deciders are counted from the baseline.
            const plain_count = blueprint.entities.length - history.getAllTransfers().size + transfers.size;
            if (!allow_modulo) return plain_count;
            const moduli = new Set(blueprint.entities.flatMap(entity => {
                const arithmetic = entity.control_behavior?.arithmetic_conditions;
                return arithmetic?.operation === "%" && arithmetic.second_constant !== undefined ? [arithmetic.second_constant] : [];
            }));
            const fixed_moduli = moduli.size;
            for (const windows of transfers.values()) {
                const split = splitClockWindows(windows.map(transfer => transfer.tick_range), duration.ticks);
                if (split !== null) moduli.add(split.modulus);
            }
            return plain_count + moduli.size - fixed_moduli;
        });
    }
    const histories: Pick<TrialRun, "simulation_duration" | "transfer_history" | "serializable_transfer_history" | "serializable_state_transition_history" | "machine_facts"> =
        extras.histories ?? {
            simulation_duration: duration,
            transfer_history: final_history,
            serializable_transfer_history: serializeTransferHistory(final_history, entity_registry, recorded_duration.ticks),
            serializable_state_transition_history: state_transition_history,
            machine_facts: machineFactsOfRegistry(entity_registry),
        };
    return {
        ...histories,
        ...(splitter_route_note !== undefined && { splitter_route_note }),
        blueprint,
        schedule,
        ...(compact === null && {
            modulo_blueprint: modulo?.blueprint,
            modulo_schedule: modulo?.schedule,
            subtick: subtickClockFor(history!),
        }),
        clock_windows: serializeClockWindows(clock_windows),
        fuel_hand_room_ticks: extras.fuel_hand_room_ticks ?? Object.fromEntries(clock.fuel_hand_room),
        ...(clock.random_margins !== undefined && { random_margins: clock.random_margins }),
        belt: clock.belt,
        output_cycle_plan,
        loop_windows: extras.loop_windows,
        search: extras.search,
        clock_only_run: extras.clock_only_run,
        fuel_consumption_view,
        unplanned_inserter_clocks: serializeInserterClocks(inserter_clocks),
        fuel_plan,
        used_lcm: recipe_lcm,
        used_terminal_swing_count,
        stability_check,
        serializable_transfer_plan,
        computed_lcm,
        derived_clock_windows: extras.derived_clock_windows,
        ...(chest_drill_clock.drills.length > 0 ? { chest_drills: chest_drill_clock.drills } : {}),
        ...(Object.keys(always_on_reasons).length > 0 ? { always_on_reasons } : {}),
    };
}

function windowTransferHistory(
    windows: ReadonlyMap<string, OpenRange[]>,
    entity_ids: ReadonlyMap<string, EntityId>,
    inserter_clocks: ReadonlyMap<string, InserterClock>,
    item_names: ReadonlyMap<string, ItemRef[]>,
): WindowTransferHistory {
    const ranges = new Map([...windows].map(([key, values]) => [entity_ids.get(key)!, values]));
    // Planned arms can share a combinator regardless of what they carry. A separate clock groups by item.
    const separateItems = new Map([...inserter_clocks.keys()].map(key => [key, item_names.get(key)]));
    return windowHistoryOf(ranges, separateItems);
}

/** The fuel clocks an exported clock settles on, with the plan of the fuel they keep up and the view of it being consumed */
interface SettledFuelClocks {
    inserter_clocks: Map<string, InserterClock>;
    fuel_plan: FuelPlan | undefined;
    fuel_consumption_view: FuelConsumptionView | undefined;
}

/**
 * Runs the exported clock for several window cycles, makes the fuel clocks from what the machines burned in it, and runs
 * it again with those. A machine burns in bursts, more in a stretch that starts as it begins to craft than its
 * crafting share says, and how often it stops depends on the windows: the run has both. The fuel clocks of the
 * plan stay when there is no run, or when a machine ran out of fuel with the measured ones.
 */
function settledFuelClocks(
    plan: UnclockedRun,
    windows: Map<string, OpenRange[]>,
    options: Pick<GenerateClockOptions, "fuel_consumption_view">,
): SettledFuelClocks {
    const { config, logger } = plan;
    const { entity_registry, crafting_shares, always_enabled_by_config, duration, inserter_clocks } = plan.run;
    const fuel_plan = fuelPlan(entity_registry, inserter_clocks, crafting_shares, duration.ticks);
    const keptFromThePlan = (fuel_consumption_view: FuelConsumptionView | undefined): SettledFuelClocks =>
        ({ inserter_clocks, fuel_plan, fuel_consumption_view });

    // the view is for fuel: a clock for an inserter taking a by-product off a machine does not need a longer run
    const has_fuel_inserter = Array.from(inserter_clocks.values()).some(it => it.kind === "fuel");
    if (!has_fuel_inserter || options.fuel_consumption_view === false) {
        return keptFromThePlan(undefined);
    }
    const swings = fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks);
    const planned_view = fuelConsumptionView(config, windows, inserter_clocks, duration.ticks, logger, false, 0, swings);
    if (planned_view === undefined) {
        return keptFromThePlan(planned_view);
    }
    // A starved pilot can still observe a faster burn than its plan allowed for. Propose clocks
    // from that observation, then require the same complete validation as every measured clock.
    const limit_lasted = new Map(planned_view.fuel_levels.flatMap(levels => levels.limit_lasts_ticks === null
        ? []
        : [[levels.machine_id, levels.limit_lasts_ticks] as const]));
    const measured_intervals = limit_lasted;
    let measured_clocks: Map<string, InserterClock>;
    try {
        measured_clocks = unplannedInserterClocks(entity_registry, duration.ticks, crafting_shares, measured_intervals, always_enabled_by_config);
    } catch (error) {
        logger.log(`Fuel clocks: kept from the plan, the measured ones cannot be made (${error instanceof Error ? error.message : error})`);
        return keptFromThePlan(planned_view);
    }
    const same = Array.from(measured_clocks, ([id, it]) => {
        const planned = inserter_clocks.get(id);
        return planned !== undefined && planned.modulus === it.modulus
            && planned.window.start_inclusive === it.window.start_inclusive && planned.window.end_inclusive === it.window.end_inclusive;
    }).every(Boolean);
    if (same) {
        return {
            inserter_clocks,
            fuel_plan: fuelPlan(entity_registry, inserter_clocks, crafting_shares, duration.ticks, limit_lasted),
            fuel_consumption_view: planned_view,
        };
    }
    // Long enough for the fuel clocks to meet the clock of the window cycle every way they do, twice over: the fuel a
    // machine is down to depends on where its fuel windows fall in what it does
    const measured_fuel_ticks = Array.from(measured_clocks.values()).filter(it => it.kind === "fuel").map(it => it.modulus);
    const merged_ticks = mergedClockTicks(duration.ticks, measured_fuel_ticks);
    const measured_view = fuelConsumptionView(config, windows, measured_clocks, duration.ticks, logger, true,
        merged_ticks === null ? 0 : 2 * merged_ticks, swings);
    if (measured_view === undefined || measured_view.ran_out_of_fuel) {
        logger.log("Fuel clocks: kept from the plan, a machine ran out of fuel with the measured ones");
        return keptFromThePlan(planned_view);
    }
    logger.log(`Fuel clocks: made from the measured burn (${Array.from(measured_clocks.values()).filter(it => it.kind === "fuel").map(it => `${it.inserter_id} every ${it.modulus}`).join(", ")})`);
    return {
        inserter_clocks: measured_clocks,
        fuel_plan: fuelPlan(entity_registry, measured_clocks, crafting_shares, duration.ticks,
            new Map(measured_view.fuel_levels.flatMap(levels => levels.limit_lasts_ticks === null
                ? [] : [[levels.machine_id, levels.limit_lasts_ticks] as const]))),
        fuel_consumption_view: measured_view,
    };
}

/** The clock-only run of a trial, as the result carries it */
export function clockOnlyRunOf(run: TrialRun): ClockOnlyRun {
    const observation_span = run.stability_check.observation_span;
    return withOutputLinesOfRun({
        ...(observation_span !== undefined && { observation_span }),
        transfer_history: run.serializable_transfer_history,
        state_transition_history: run.serializable_state_transition_history,
    }, outputLinesOfRun(run));
}

/**
 * The tail every clock made from a plan goes through: with `verify_as_built`, the clock-only check of the windows
 * (the build driven by them alone, from several start phases and over a long run) and, where it holds, the windows
 * of the inserters that take out of a loop of machines (unless `loop_windows` is false); then the export. The
 * plan's `stability_check` takes the check's verdict.
 *
 * The windows of the loop are tried wherever the clock-only check holds, whether the planning run held or not: the
 * planning run of a build with a loop lets the loop run free, and on agricultural science makes 432 of the 400 a window cycle
 * of every clock, whose verdict follows the clock-only check alone (see `holds` in alternatives.ts). Under the new
 * dispatch (simulation/dispatch.ts) they are tried where it does not hold too, and kept where the clock holds with them:
 * a clock planned for a loop can fail with the loop running free and hold with its windows.
 */
type ClockCheckExtras = Pick<ClockExportExtras, "search" | "left_open" | "validate_windows" | "witness_program"> & {
    /** A search's confirmation that passed on exactly `windows`, whose early stages the check here takes over */
    verified?: { windows: Map<string, OpenRange[]>; run: AsBuiltRun };
    /** Given the clock-only check the verdict is of, with the windows it ran on (the loop's added where it has them) */
    on_as_built?: (run: AsBuiltRun, windows: Map<string, OpenRange[]>) => void;
    /** Stops after a holding long run. `completedClockCheck` finishes it. */
    through?: "long-run";
};

export function checkedClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions, extras: undefined, discard_after_long_run: (wakeups: number) => boolean): BlueprintGenerationResult | null;
export function checkedClock(plan: UnclockedRun, clock: PlannedClock, windows: Map<string, OpenRange[]>,
    options?: GenerateClockOptions, extras?: ClockCheckExtras): BlueprintGenerationResult;
export function checkedClock(
    plan: UnclockedRun,
    clock: PlannedClock,
    windows: Map<string, OpenRange[]>,
    options: GenerateClockOptions = {},
    extras: ClockCheckExtras = {},
    discard_after_long_run?: (wakeups: number) => boolean,
): BlueprintGenerationResult | null {
    const { config, logger, run: { stability_check, total_expected_output, duration, output_cycle_plan } } = plan;
    const window_cycle = duration.exact_ticks ?? duration.ticks;
    const swings = fractionalSwingsOf(output_cycle_plan, duration.exact_ticks);
    const long_run_ticks = longRunTicksOf(plan);
    let clock_only_run: ClockOnlyRun | undefined;
    let loop_windows: BlueprintGenerationResult["loop_windows"];
    let item_names: ReadonlyMap<string, ItemRef[]> | undefined;
    if (options.verify_as_built ?? false) {
        const report = (n: number, total: number) => options.on_progress_detail?.(`Checking clock-only output, clock start ${n}/${total}`);
        // a confirmed search pick ran the same unshifted run, pickup phase starts and long run on these windows
        const passed = extras.verified !== undefined && extras.verified.windows === windows
            ? { run: extras.verified.run, long_run_ticks: FREE_RUNNING_CHECK_TICKS } : undefined;
        const input = [config, windows, window_cycle, logger, AS_BUILT_START_PHASES, report, long_run_ticks,
            passed, false, "loop-windows", swings] as const;
        // a takt output witness's blueprint builds one decider per arm, in the order of the arms' numbers
        const witness = extras.witness_program !== undefined;
        // the identical check may have run for the room's trial on exactly these windows (see clockOfPlan)
        const as_built_run = clock.as_built_run !== null && windows === clock.windows ? clock.as_built_run
            : withWitnessDeciderOrder(witness, () => withFindProductionTrial(() => discard_after_long_run === undefined ? runAsBuiltCheck(...input, extras.through ?? "starts")
                : runAsBuiltCheck(...input, discard_after_long_run)));
        if (as_built_run === null) {
            // A discarded retry can still fail to export. Give the caller that error without publishing a partial check.
            exportClock(plan, clock, windows, options);
            return null;
        }
        let kept_run = as_built_run;
        // also where the clock does not hold without them: the windows of a loop can make it hold
        if (options.loop_windows !== false) {
            const looped = withWitnessDeciderOrder(witness, () => trialWithLoopWindows(config, windows, window_cycle, as_built_run, AS_BUILT_START_PHASES,
                logger, options.on_progress_detail, false, options.loop_windows !== "out-of-loop", swings));
            if (looped !== null) {
                withdrawFindCheck(as_built_run.check, "loop changed");
                kept_run = looped;
                windows = looped.windows;
                loop_windows = looped.loop_windows;
                item_names = looped.item_names;
            }
        }
        stability_check.as_built = kept_run.check;
        extras.on_as_built?.(kept_run, windows);
        clock_only_run = clockOnlyRunOf(kept_run.result);
        stability_check.holds = stability_check.holds && stability_check.as_built.holds;
        logger.log(`As-built check (enable windows only, ${stability_check.as_built.start_phases_checked} start phases): actual=${stability_check.as_built.actual_output_items} expected=${total_expected_output} stable=${stability_check.as_built.holds}`);
    }
    return exportClock(plan, clock, windows, options, { clock_only_run, loop_windows, item_names,
        search: extras.search, left_open: extras.left_open, validate_windows: extras.validate_windows, witness_program: extras.witness_program });
}

/**
 * The long run of a clock's clock-only check: windows that carry part hands from one window cycle to the next are run for
 * several window cycles, to see every result taken out as it comes (exhaust.ts)
 */
function longRunTicksOf(plan: UnclockedRun): number {
    const { duration, output_cycle_plan } = plan.run;
    return output_cycle_plan.exhaust === undefined ? FREE_RUNNING_CHECK_TICKS
        : Math.max(FREE_RUNNING_CHECK_TICKS, EXHAUST_CHECK_WINDOW_CYCLES * duration.ticks);
}

/**
 * The clock-only check of `checkedClock` with `through` "long-run", finished: the other taker orders and the start phases,
 * on the same plan and windows (those `checkedClock` was given, the loop's windows left out). The check is the one a check
 * run through gives.
 */
export function completedClockCheck(plan: UnclockedRun, windows: Map<string, OpenRange[]>, run: AsBuiltRun): AsBuiltRun {
    return completedAsBuiltCheck(plan.config, windows, plan.run.duration.ticks, plan.logger, run, AS_BUILT_START_PHASES, longRunTicksOf(plan),
        fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks));
}

/**
 * The crafting cycle as a run hands it out (`BuildRun`): the output machines and inserters as the config's entities, which
 * a planning answer of the core gives with no simulation context (core-result.ts `planningRunOf`)
 */
interface RunOutputCycle {
    target_production_rate: TargetProductionRate;
    /** The machines that make (or destroy) the target, one for each output inserter */
    output_machine_state_machines: Machine[];
    /** One output inserter per output machine, which the swings of a cycle are counted by */
    output_inserters: Inserter[];
    /** Every inserter that takes the target item out of the build */
    all_output_inserters: Inserter[];
    output_cycle_plan: OutputCyclePlan;
}

/**
 * The crafts each machine of a build made in its prepare step, by machine id (`MachineState.craftCount`): all the planner
 * reads of a prepared build. From TypeScript's prepare (`craftsOfContext`) or from the core's (core-check.ts `corePrepare`).
 */
export type PreparedCrafts = ReadonlyMap<string, number>;

/** The crafting cycle of a build as `plannedOutputCycleOf` plans it: the output machines and inserters as the registry's entities */
export interface PlannedCycleOfEntities {
    target_production_rate: TargetProductionRate;
    /** The machines that make (or destroy) the target, in the registry's order */
    output_machines: Machine[];
    /** One output inserter per output machine, which the swings of a cycle are counted by */
    output_inserters: Inserter[];
    /** Every inserter that takes the target item out of the build, in the registry's order */
    all_output_inserters: Inserter[];
    output_cycle_plan: OutputCyclePlan;
}

/**
 * `planOutputCycle` of the entities of a build and the crafts its prepare step made (none are read for a target that
 * counts an item destroyed): no simulation context is read
 */
export function plannedOutputCycleOf(config: Config, entity_registry: ReadableEntityRegistry, crafts: PreparedCrafts, logger: Logger,
    fractional_swings: boolean = false, equal_output_shares?: true): PlannedCycleOfEntities {
    const outputs = outputsOfBuild(config, entity_registry);
    const output_cycle_plan = computeOutputCyclePlan(
        outputs.target_production_rate,
        outputs.output_machines,
        crafts,
        entity_registry,
        outputs.output_inserters,
        config,
        logger,
        fractional_swings,
        equal_output_shares,
    );
    if (usesEqualOutputShares(output_cycle_plan)) assertLaneCapacity(config, output_cycle_plan);
    return { ...outputs, output_cycle_plan };
}

/**
 * The output swings a cycle the output machines of a prepared build can make before they block, before the cycle plan
 * makes them whole (maxSwingsPossibleOf), as the planning run finds them; for a target that counts an item made
 */
export function maxSwingsOfPreparedBuild(config: Config, logger: Logger, fractional_swings = false): Fraction {
    assert(config.setpoint.counts !== "destroyed", "a target that counts an item destroyed is planned with no prepare step");
    const outputs = outputsOfBuild(config, createEntityRegistryFromConfig(config));
    return maxSwingsPossibleOf(outputs.output_machines, new Map(corePrepare(config, false).crafts),
        outputs.output_inserters, config, logger, fractional_swings);
}

/** The machines that make (or destroy) the target and the inserters that take it out, once the target is checked */
function outputsOfBuild(config: Config, entity_registry: ReadableEntityRegistry): Omit<PlannedCycleOfEntities, "output_cycle_plan"> {
    assertOutputTransferGenerationSupported(config);
    const target_production_rate = TargetProductionRate.fromConfig(config.setpoint);

    // Find all output machines: the machines that produce the target output item, or that destroy it
    const target = { item: target_production_rate.machine_production_rate.item, counts: target_production_rate.counts };
    const returned = returnedTargetRefusal(target, target_production_rate.exact_setpoint ?? target_production_rate.total_production_rate.amount_per_second.toDecimal(),
        entity_registry);
    if (returned !== null) {
        throw new Error(returned);
    }
    const target_machine_ids = new Set(targetMachinesOf(target, entity_registry).map(it => it.entity_id.id));
    const output_machines = entity_registry.getAll().filter(Entity.isMachine).filter(it => target_machine_ids.has(it.entity_id.id));
    assert(
        output_machines.length > 0,
        target.counts === "made" ? `No machine with output item ${itemLabel(target.item)} found`
            : `No machine takes ${itemLabel(target.item)} in from outside the build to destroy it`
    );

    // validate setpoint can be met
    const capacities = output_machines
        .map(machine => targetCapacityPerSecond(machine, target, config, entity_registry));
    const rate = target_production_rate.exact_setpoint;
    if (rate) {
        const capacity = compareRateToCapacity(rate, capacities.map(ratioOf), config.setpoint.copies);
        assert(!capacity.above, `The current configuration cannot meet the setpoint. Total output capacity is ${capacity.bound} items/second, but the setpoint is ${rateText(rate)} items/second.`);
    } else {
        const total_output_capacity_per_second = capacities.reduce((a, b) => a.add(b), fraction(0))
            .multiply(fraction(config.setpoint.copies));
        assert(total_output_capacity_per_second.toDecimal() >= target_production_rate.total_production_rate.amount_per_second.toDecimal(),
           "The current configuration cannot meet the setpoint. " +
           `Total output capacity is ${total_output_capacity_per_second.toDecimal()} items/second, ` +
           `but the setpoint is ${target_production_rate.total_production_rate.amount_per_second.toDecimal()} items/second.`
        );
    }

    // Every inserter that takes the target item out of the build, or out of the container its machine puts it into; a
    // machine can have several
    if (output_machines.every(machine => machine.output.outputBlock === null)) {
        return { target_production_rate, output_machines, output_inserters: [], all_output_inserters: [] };
    }
    const inserters = entity_registry.getAll().filter(Entity.isInserter);
    const output_ids_by_machine = new Map(output_machines.map(machine => [machine.entity_id.id,
        new Set(targetInsertersOf(machine, target, entity_registry).map(it => it.entity_id.id))] as const));
    // machines that put the product into one container share its takers: each is counted once
    const all_output_inserters = Array.from(new Set(Array.from(output_ids_by_machine.values()).flatMap(ids => inserters.filter(it => ids.has(it.entity_id.id)))));
    // One of them per output machine, which the swings of a cycle are counted by
    const output_inserters = output_machines.map(machine => {
        const ids = output_ids_by_machine.get(machine.entity_id.id)!;
        const inserter = all_output_inserters.find(it => ids.has(it.entity_id.id));
        assert(
            inserter !== undefined,
            `No inserter with source machine ${machine.entity_id} found`
        );
        return inserter;
    });

    return { target_production_rate, output_machines, output_inserters, all_output_inserters };
}

/** The cycles the clock needs to make every hand whole, and the plan of the hands */
interface TransferPlan {
    /** The cycles the swing counts need to be whole */
    computed_lcm: number;
    /** The cycles of the clock: the config's override of computed_lcm, where it has one */
    recipe_lcm: number;
    serializable_transfer_plan: SerializableTransferPlan;
}

/** The hands every inserter and drill moves per crafting cycle, and the cycles the clock needs to make them whole */
export function transferPlanOf(config: Config, output_cycle_plan: OutputCyclePlan, entity_registry: ReadableEntityRegistry): TransferPlan {
    const swing_counts = output_cycle_plan.entity_transfer_map;
    assertBeltFillersPlanned(entity_registry, swing_counts);

    const ignored = ignoredLcmItemsOf(output_cycle_plan);
    const ignored_ingredients = ignored.length > 0 ? ignored : undefined;
    const serializable_transfer_plan = EntityTransferCountMap.serialize(swing_counts, ignored_ingredients, output_cycle_plan.production_rate.exact_setpoint);
    const { computed_lcm } = serializable_transfer_plan;
    return {
        computed_lcm,
        recipe_lcm: planningPeriodOf(config) ?? computed_lcm,
        serializable_transfer_plan,
    };
}

/** An inserter filling a belt nothing in the config empties has no rate to plan for */
function assertBeltFillersPlanned(entity_registry: ReadableEntityRegistry, swing_counts: EntityTransferCountMap): void {
    for (const inserter of entity_registry.getAll().filter(Entity.isInserter)) {
        if (!EntityId.isBelt(inserter.sink.entity_id) || swing_counts.has(inserter.entity_id)) {
            continue;
        }
        if (isByProductOnlyInserter(entity_registry, inserter)) {
            continue;
        }
        const items = Array.from(inserter.filtered_items, item => itemLabel(item)).join(", ");
        throw new Error(
            `Inserter ${inserter.entity_id.number} puts ${items} onto belt ${inserter.sink.entity_id.number}, `
            + `but nothing in the configuration takes it off. Make it an export belt with a consumption rate (items/s) on that lane.`
        );
    }
}

/**
 * The bin at whose boundaries equal simulation states repeat forever: every control of the build is a fixed clock
 * (always on, or windows of a stated window cycle), so the next tick is a function of the entity states and of where
 * each clock stands, and at boundaries of this bin every clock stands where it stood at the last one. The bin is the
 * window cycle for a build clocked throughout on whole ticks, the whole-tick repeat of a fractional window cycle, and their
 * merge with the moduli of the clocks inserters have of their own (fuel), as one combinator would count them
 * (see mergedClockTicks). Null when some control decides from more than the tick (AUTO), or no whole-tick
 * repeat exists: a repeated state then proves nothing.
 */
export function provenRepeatBin(config: Config, window_cycle_ticks: number, exact?: Ratio): { ticks: number; window_cycles: number } | null {
    const moduli = new Set<number>();
    const fixed = (control: EnableControlOverrideConfig | undefined): boolean => {
        if (control === undefined) {
            return false;
        }
        if (control.mode === "ALWAYS") {
            return true;
        }
        if (control.mode !== "CLOCKED" || control.window_cycle_ticks === undefined) {
            return false;
        }
        moduli.add(control.window_cycle_ticks);
        return true;
    };
    if (!config.inserters.every(inserter => fixed(inserter.overrides?.enable_control))
        || !(config.drills?.configs ?? []).every(drill => fixed(drill.overrides?.enable_control))) {
        return null;
    }
    const repeat = subtickClockForWindowCycle(window_cycle_ticks, exact);
    const base = Number.isInteger(window_cycle_ticks) ? { ticks: window_cycle_ticks, window_cycles: 1 }
        : repeat === null ? null : { ticks: repeat.window_cycle_ticks, window_cycles: repeat.scale };
    if (base === null) {
        return null;
    }
    const own_moduli = Array.from(moduli).filter(modulus => modulus !== window_cycle_ticks);
    if (own_moduli.length === 0) {
        return base;
    }
    const merged = mergedClockTicks(base.ticks, own_moduli);
    if (merged === null || merged >= SIMULATION_BUDGET_TICKS) {
        return null;
    }
    return { ticks: merged, window_cycles: (merged / base.ticks) * base.window_cycles };
}

/** Longest the fuel consumption view runs, in simulated ticks */
const MAX_FUEL_VIEW_TICKS = 100_000;

/** Full hands of fuel the slowest burning machine gets through over the fuel consumption view */
const FUEL_VIEW_HANDS = 4;

/**
 * Runs the exported clock for several window cycles so a fuel inserter shows inserting. One window cycle seldom does: a hand of
 * fuel lasts a machine longer than that, and the fuel slot's limit skips the window until it has burned down. The run
 * starts at four times the longest a full hand lasts, enough for each machine to be refilled a few times, and doubles
 * while no fuel inserter swung.
 */
function fuelConsumptionView(
    config: Config,
    windows: Map<string, OpenRange[]>,
    inserter_clocks: ReadonlyMap<string, InserterClock>,
    window_cycle_ticks: number,
    logger: Logger,
    /** Run the fuel inserters on `inserter_clocks`, and not on the fuel clocks the run would make from its own plan */
    on_these_fuel_clocks: boolean,
    /** Run at least this long, as far as the longest run allows */
    min_ticks: number = 0,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): FuelConsumptionView | undefined {
    const registry = createEntityRegistryFromConfig(config);
    const fuel_inserters = fuelOnlyInserters(registry);
    const hand_lasts = Math.max(...fuel_inserters.map(inserter => {
        const machine = registry.getEntityByIdOrThrow(inserter.sink.entity_id);
        if (!Entity.isMachine(machine) || !machine.fuel_slot || !machine.fuel_consumption) {
            return 0;
        }
        return handSizeFor(inserter, machine.fuel_slot.fuel.item_name) / machine.fuel_consumption.rate_per_tick;
    }), 0);
    const max_window_cycles = Math.floor(MAX_FUEL_VIEW_TICKS / window_cycle_ticks);
    if (max_window_cycles < 1) {
        return undefined;
    }

    const fuel_inserter_ids = fuel_inserters.map(inserter => inserter.entity_id.id);
    let window_cycles = Math.min(Math.max(2, Math.ceil(FUEL_VIEW_HANDS * hand_lasts / window_cycle_ticks), Math.ceil(min_ticks / window_cycle_ticks)), max_window_cycles);
    while (true) {
        // the windows are run as they are: observing them again would return that run instead, without the fuel levels
        const run = withTickPurpose("fuel_view", () => runClockOnBuild(
            { ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windows, window_cycle_ticks, logger,
            { ...swings, simulate_window_cycles: window_cycles, fuel_levels: true },
            on_these_fuel_clocks ? inserter_clocks : undefined,
        ), { claim: true });
        const swung = run.serializable_transfer_history.entities
            .some(entity => fuel_inserter_ids.includes(entity.entity_id) && entity.transfers.length > 0);
        if (swung || window_cycles >= max_window_cycles) {
            logger.log(`Fuel consumption view: ${window_cycles} window cycles, fuel inserters ${swung ? "swing" : "did not swing"}`);
            return {
                window_cycles,
                duration_ticks: window_cycles * window_cycle_ticks,
                ...(run.clock_tick_at_start !== undefined && { clock_tick_at_start: run.clock_tick_at_start }),
                fuel_inserter_ids,
                fuel_swings_recorded: swung,
                fuel_levels: run.fuel_levels ?? [],
                ran_out_of_fuel: (run.fuel_levels ?? []).some(levels => levels.empty_ticks > 0),
                transfer_history: run.serializable_transfer_history,
                state_transition_history: run.serializable_state_transition_history,
            };
        }
        window_cycles = Math.min(window_cycles * 2, max_window_cycles);
    }
}

/**
 * The windows of a clock with the inserters outside the plan that repeat on the clock of the window cycle. An inserter on a
 * clock of its own (fuel) has no windows on it.
 */
export function withInserterClocks(
    windows: Map<string, OpenRange[]>,
    inserter_clocks: ReadonlyMap<string, InserterClock>,
    window_cycle_ticks: number,
): Map<string, OpenRange[]> {
    if (inserter_clocks.size === 0) {
        return windows;
    }
    const result = new Map(windows);
    for (const [inserter_id, clock] of inserter_clocks) {
        if (clock.own_clock) {
            result.delete(inserter_id);
        } else {
            result.set(inserter_id, clockWindowsOverWindowCycle(clock, window_cycle_ticks));
        }
    }
    return result;
}

/**
 * The inserters and drills the config sets to always enabled. They get no clock windows, so no combinator in the
 * blueprint, and the checks of a clock run them always enabled.
 */
export function alwaysEnabledByConfig(config: Config): Set<string> {
    return new Set(Array.from(buildEnableControlOverrideMap(config))
        .filter(([, override]) => override.mode === "ALWAYS")
        .map(([entity_id]) => entity_id));
}

/** The inserters and drills the config sets to Clocked: their windows are the build's */
export function clockedByConfig(config: Config): Set<string> {
    return new Set(Array.from(buildEnableControlOverrideMap(config))
        .filter(([, override]) => override.mode === "CLOCKED")
        .map(([entity_id]) => entity_id));
}

/** A cargo arm keeps its planned pulse even after the silo fills and accepted transfers stop. */
function cargoWindows(config: Config, registry: ReadableEntityRegistry, period: number): Map<string, OpenRange[]> {
    const windows = new Map<string, OpenRange[]>();
    const overrides = buildEnableControlOverrideMap(config);
    for (const entity of registry.getAll()) {
        if (!Entity.isInserter(entity) || entity.filtered_items.size === 0
            || !Entity.isBelt(registry.getEntityByIdOrThrow(entity.source.entity_id))) continue;
        const sink = registry.getEntityByIdOrThrow(entity.sink.entity_id);
        if (!Entity.isChest(sink) || !Chest.isRocketSilo(sink)) continue;
        const id = entity.entity_id.id;
        if ((overrides.get(id)?.mode ?? "AUTO") !== "AUTO") continue;
        // Match the cargo pulse in planning/controls.rs, independently of transfer history.
        windows.set(id, [OpenRange.from(0, Math.min(7, period - 1))]);
    }
    return windows;
}

/**
 * The windows the planned transfers ran in. Inserters that are left always enabled get none, nor does what the config
 * sets to always enabled.
 */
export function windowsFromHistory(
    history: InventoryTransferHistory,
    entity_registry: ReadableEntityRegistry,
    always_enabled_by_config: ReadonlySet<string>,
): Map<string, OpenRange[]> {
    const always_enabled = new Set(alwaysEnabledInserters(entity_registry).map(it => it.entity_id.id));
    // the belt window ends stand as given where they were not recorded transfer ends, or where they feed fuel:
    // on a build with always-enabled inserters the belt windows are synthesized to stay open through late pickups
    // (windowsOfThePlanWhereInsertersRunFree); a mixed fuel-and-ingredient window's end holds the room a hand of
    // fuel needs ahead of the planned hands (fuelHandRoomTicks); and a dedicated fuel inserter's recorded ranges
    // set the cadence its own fuel clock is derived from, which the trim would stretch (a machine then runs dry)
    const keep_belt_ends = always_enabled.size > 0 ? null : new Set([
        ...Array.from(fuelHandRoomTicks(entity_registry)).filter(([, ticks]) => ticks > 0).map(([id]) => id),
        ...fuelOnlyInserters(entity_registry).map(inserter => inserter.entity_id.id),
    ]);
    const windows = new Map<string, OpenRange[]>();
    for (const [entity_id, transfers] of history.entries()) {
        if (!always_enabled.has(entity_id.id) && !always_enabled_by_config.has(entity_id.id)) {
            const ranges = OpenRange.reduceRanges(transfers.map(t => t.tick_range));
            windows.set(entity_id.id, keep_belt_ends === null || keep_belt_ends.has(entity_id.id)
                ? ranges
                : beltFedWindowEndsBeforeTheReturnSwing(ranges, entity_registry, entity_id));
        }
    }
    return windows;
}

/**
 * A belt-fed inserter's recorded ranges end where its last drop of the window lands, and its per-item ranges
 * interleave into the window, so the end cannot be trimmed per transfer as a machine-fed inserter's is (see
 * trimEndsToAvoidBackSwingWakeLists). Each window is pulled back one rotation instead: left open through the
 * return swing of its last drop, the returned hand grabs again in the window's last tick — on a backed-up belt
 * every time, one belt stack a window cycle, which came out as an extra full hand every 4th window cycle and one extra output
 * hand every 16th on the over-hood builds (in-game confirmed; see tests/game/builds/README.md).
 */
function beltFedWindowEndsBeforeTheReturnSwing(
    ranges: OpenRange[],
    entity_registry: ReadableEntityRegistry,
    entity_id: EntityId,
): OpenRange[] {
    const entity = entity_registry.getEntityById(entity_id);
    if (entity === null || !Entity.isInserter(entity)) {
        return ranges;
    }
    const source = entity_registry.getEntityById(entity.source.entity_id);
    if (source === null || !Entity.isBelt(source)) {
        return ranges;
    }
    const rotation = entity.animation.rotation.ticks;
    return ranges.map(range => OpenRange.from(range.start_inclusive,
        Math.max(range.start_inclusive, range.end_inclusive - rotation)));
}

function serializeClockWindows(windows: Map<string, OpenRange[]>): SerializableClockWindows {
    return Object.fromEntries(Array.from(windows, ([key, ranges]) =>
        [key, ranges.map(r => ({ start: r.start_inclusive, end: r.end_inclusive }))]
    ));
}

/**
 * The crafts of each machine, by id, in the prepare step of the build with backpressure at its pickups, every lane without a
 * consumption a dead end there, whatever end it states (withEveryLaneEnd), but for a belt with an export lane that an
 * inserter other than the legendary stack inserter takes from; null where the prepare
 * step that was run counts them: the lanes have backpressure already, no inserter takes from a belt, the config sets the
 * output swings, or the plan takes fractional swings, whose swings per cycle are the build's own count, not a cap.
 *
 * Whole output swings each output cycle are at most what a machine makes from the hands it gets before its output blocks, and
 * the swing backoff only lowers them. On moving belts the prepare step's machines start empty and get their first
 * hands as fast as the belt brings them: on the express moving half-tile pickups the electromagnetic plant gets one
 * hand of each ingredient before its output blocks where backpressure gives it two, so the plan had 2 output swings,
 * a window cycle of part ticks that no moving clock can be made for, and never reached 3, where observed windows hold.
 */
function craftsWithBackpressure(config: Config, fractional_swings: boolean): Map<string, number> | null {
    if (everyInputLaneIsDeadEnd(config, laneFactsOfConfig(config)) || config.overrides?.terminal_swing_count !== undefined
        || fractional_swings || !config.inserters.some(inserter => inserter.source.type === "belt")) {
        return null;
    }
    // a belt with an export lane that an inserter other than the legendary stack inserter takes from stays as it is: its
    // export lane keeps its infinite end, and one lane backed up beside one that moves was not recorded (the core's
    // build with every lane a dead end leaves the same belts)
    const taken_by_other_kinds = new Set(config.inserters.filter(inserter => inserter.source.type === "belt" && beltPickupCalibrationOf(inserter) === null)
        .map(inserter => inserter.source.id));
    const dead_end = withEveryLaneEnd(config, "dead_end", belt => taken_by_other_kinds.has(belt.id)
        && (belt.lanes as readonly { consumption_per_second?: number }[]).some(lane => lane.consumption_per_second !== undefined));
    return new Map(corePrepare(dead_end, true).crafts);
}

/**
 * The output swings a cycle each output machine can make before its output blocks, the fewest of them: what the prepare
 * step crafted over the output inserter's hand. This function assumes all machines have finished crafting while not
 * having any items pulled out of their inventories. Where the belts move, whole swings are counted with backpressure
 * (see craftsWithBackpressure). A count the config forces is the count.
 */
function maxSwingsPossibleOf(
    output_machines: Machine[],
    crafts: PreparedCrafts,
    output_inserters: Inserter[],
    config: Config,
    logger: Logger,
    fractional_swings: boolean,
): Fraction {
    assert(
        output_machines.length === output_inserters.length,
        `Mismatch between output machines (${output_machines.length}) and output inserters (${output_inserters.length})`
    );

    const crafts_with_backpressure = craftsWithBackpressure(config, fractional_swings);
    let max_swings_possible: Fraction | null = swingsMadeOf(output_machines, crafts, output_inserters, crafts_with_backpressure, logger);

    if (config.overrides?.terminal_swing_count !== undefined) {
        max_swings_possible = fraction(config.overrides.terminal_swing_count);
        logger.log(`Overriding max swings possible to ${max_swings_possible} due to configuration override`);
    }
    return max_swings_possible!;
}

/**
 * The output swings a cycle the output machines make before they block, the fewest of them: what each crafted over its
 * output inserter's hand, by the crafts with backpressure where they are given (`craftsWithBackpressure`), else
 * by what the prepare step crafted. Logged where a logger is given.
 */
function swingsMadeOf(
    output_machines: Machine[],
    prepared: PreparedCrafts,
    output_inserters: Inserter[],
    crafts_with_backpressure: Map<string, number> | null,
    logger?: Logger,
): Fraction {
    const output_item_name = output_machines[0].output.item_name;
    let fewest: Fraction | null = null;
    for (let i = 0; i < output_machines.length; i++) {
        const output_machine = output_machines[i];
        const inserter = output_inserters[i];
        const crafted = prepared.get(output_machine.entity_id.id);
        assert(crafted !== undefined, `No crafts of ${output_machine.entity_id.id} in the prepared build`);
        const crafts = crafts_with_backpressure?.get(output_machine.entity_id.id) ?? crafted;
        const output_crafted = crafts * output_machine.output.amount_per_craft.toDecimal();
        logger?.log(`Output machine ${output_machine.entity_id.id} crafted ${output_crafted} ${itemLabel(output_item_name)}`
            + (crafts_with_backpressure === null ? "" : " with its belts backed up"));

        const machine_max_swings = fraction(output_crafted).divide(handSizeFor(inserter, output_item_name));

        if (fewest === null || machine_max_swings.toDecimal() < fewest.toDecimal()) {
            fewest = machine_max_swings;
        }
    }
    return fewest!;
}

/**
 * Helper function to compute the crafting cycle plan: for a target that counts an item made, on the output swings a
 * cycle the output machines can make (maxSwingsPossibleOf); for one that counts an item destroyed, by arithmetic, with
 * the decision of its results' windows that the build plan records.
 *
 * For multiple output machines, the max swings possible is computed as the minimum across all machines
 * to ensure all machines can complete the required swings.
 */
function computeOutputCyclePlan(
    target_production_rate: TargetProductionRate,
    output_machines: Machine[],
    crafts: PreparedCrafts,
    entity_registry: ReadableEntityRegistry,
    output_inserters: Inserter[],
    config: Config,
    logger: Logger,
    fractional_swings: boolean,
    equal_output_shares?: true,
): OutputCyclePlan {
    assert(
        output_machines.length > 0,
        "At least one output machine is required"
    );
    if (target_production_rate.counts === "destroyed") {
        // planned by arithmetic: no prepare run counts its hands (see OutputCyclePlan.create); whether its results get
        // windows of their own is the build plan's decision
        const exhaust = buildPlanOfConfig(config, entity_registry)?.exhaust ?? undefined;
        return OutputCyclePlan.create(target_production_rate, entity_registry, config, fraction(1), config.overrides ?? {}, exhaust);
    }
    const max_swings_possible = maxSwingsPossibleOf(output_machines, crafts, output_inserters, config, logger, fractional_swings);
    const plan = OutputCyclePlan.create(target_production_rate, entity_registry, config, max_swings_possible, config.overrides ?? {}, undefined,
        fractional_swings, false, equal_output_shares);
    fractional_starts.set(plan, swingsMadeOf(output_machines, crafts, output_inserters, null));
    return plan;
}

/**
 * The most of the target a machine can make or destroy a second: what it makes of the item (its main product's rate, as
 * its Yield trait gives it), or, for a target that counts the item destroyed, its crafts a second times what a craft uses
 * of the item less what comes back into it. What comes back is the exact amount a craft gives of it, which the machine
 * holds and its Yield trait only as a decimal, so that one is read off the machine.
 */
function targetCapacityPerSecond(machine: Machine, target: TargetItem, config: Config, registry: ReadableEntityRegistry): Fraction {
    if (target.counts === "made") {
        return mainProductRateOf(traitsOf(config), machine.entity_id.id);
    }
    const used = fraction(machine.inputs.getOrThrow(target.item).ingredient.amount);
    const result_target = machine.result_target;
    const comes_back = result_target !== undefined && registry.getAll().filter(Entity.isInserter).some(inserter =>
        inserter.source.entity_id.id === result_target.id && inserter.sink.entity_id.id === machine.entity_id.id && inserter.filtered_items.has(target.item));
    const returned = comes_back ? machine.outputs.find(output => sameItem(output.item_name, target.item))?.amount_per_craft ?? fraction(0) : fraction(0);
    return fraction(machine.crafting_rate.crafts_per_tick).multiply(60).multiply(used.subtract(returned));
}

/**
 * Builds a map of entity ID string to EnableControlOverrideConfig from the configuration.
 * 
 * Inserters use 1-based array index as entity ID with format "inserter:N".
 * Drills use their explicit `id` field with format "drill:N".
 */
function buildEnableControlOverrideMap(config: Config): EntityEnableControlOverrideMap {
    const map: EntityEnableControlOverrideMap = new Map();

    // Process inserter overrides (1-based array index as entity ID)
    config.inserters.forEach((inserter_config, index) => {
        const entity_id = EntityId.forInserter(inserter_config.id ?? index + 1).id;
        const enable_control_override = inserter_config.overrides?.enable_control;
        if (enable_control_override !== undefined) {
            map.set(entity_id, enable_control_override);
        }
    });

    // Process drill overrides (explicit id field). A drill into a chest without one is always enabled in the planning
    // run; its windows are made from its takers' afterwards (see chestDrillWindows)
    if (config.drills !== undefined) {
        config.drills.configs.forEach((drill_config) => {
            const entity_id = EntityId.forDrill(drill_config.id).id;
            const enable_control_override = drill_config.overrides?.enable_control;
            if (enable_control_override !== undefined) {
                map.set(entity_id, enable_control_override);
            }
        });
    }

    return map;
}

// ============================================================================
// History observers
// ============================================================================

/**
 * Where a belt-fed inserter's pickup counts from when it waited at its machine's output block (simulation/dispatch.ts):
 * from the tick another inserter took the machine's products down from the block, not from the tick it was next
 * updated. An inserter asleep at the block is woken by the take and updated first in the next tick (recorded in Factorio
 * 2.1.24: tests/game/mechanics/control-latency/), so its first stack comes a tick after the take, and the window read
 * off the run (`windowsFromHistory`) opens at the take. A hand from a machine or a chest, and a hand that waited at the
 * insertion limit (room made by the machine's craft, after the inserters of the tick), start their pickup in the tick
 * they are updated and are left as they are.
 */
/** Where a belt-fed inserter's pickup after a wait at its machine's output block is recorded from (see `RunOptions.pickup_start`) */
export type PickupStart = "take" | "entry";
