import { compareRateToCapacity, composedPeriod, periodAtLimit, rateText } from "../../config/setpoint-rate";
import { fractionOf, ratioOf, type Ratio } from "../../entities/traits/ratio";
import { BuildCopies, twinOf } from "../sequence/build-copies";
import { ClockWindowCycleLimitError, SIMULATION_BUDGET_TICKS, type SwingWindowCyclePruning } from "./clock-window-cycle-limit";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import assert from "../../common/assert";
import type { NotMadeClock } from "../why-not-stable";
import { makerLogOn, type MakerLogSink } from "../maker-log";
import { corpusFieldValues } from "./run-corpus";
import { backendRun, coreModeBackend } from "./run-backend";
import { isUnreadValue } from "./core-result";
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
import { DebugObserverFactory } from "../sequence/debug/debug-observer-factory";
import { DebugSettingsProvider, MutableDebugSettingsProvider } from "../sequence/debug/debug-settings-provider";
import { InserterClock, byProductOnlyInserters, clockWindowsOverWindowCycle, fuelOnlyInserters, isByProductOnlyInserter, alwaysEnabledInserters, loopInserters, unplannedInserterClocks } from "../sequence/unplanned-inserter-clock";
import { BackpressureFillStep, fillsAreObserved, reportFill } from "../runner/steps/backpressure-fill-step";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { MovingPickupPhases, SimulationContext } from "../sequence/simulation-context";
import { Duration, OpenRange } from "../../data-types";
import { Entity, EntityId, handSizeFor, Inserter, Machine, ReadableEntityRegistry } from "../../entities";
import { TargetProductionRate } from "../target-production-rate";
import { EntityState, InserterHandContents, InserterState, MachineState } from "../../state";
import Fraction, { fraction } from "../../data-types/fraction";
import { ClockSchedule, createSignalPerInserterBlueprint, mergedClockTicks, SignalPerInserterBlueprint, SubtickClock } from "../blueprint";
import { FactorioBlueprint } from "../../blueprints/blueprint";
import { RelativeTickProvider, TickProvider } from "../../simulation/current-tick-provider";
import { ResettableRegistry } from "../../simulation/controls/resettable-registry";
import { CraftingMachineArchetype } from "../../simulation/archetypes/crafting-machine";
import { EntityTransferCountMap, SerializableTransferPlan } from "../sequence/cycle/swing-counts";
import { returnedTargetRefusal, TargetItem, targetInsertersOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import { neverBlockingBranchesOf, type TerminalBranch } from "../terminal-rate";
import { mainProductRateOf, traitsOf } from "../../entities/traits/traits-of";
import { CraftingMargin, RandomAmountMargin, randomAmountMargins } from "../random-margins";
import { EXHAUST_CHECK_WINDOW_CYCLES, ExhaustPlan } from "../exhaust";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import { InventoryTransfer } from "../sequence/inventory-transfer";
import { InserterTransferTracker } from "../../simulation/observers/inserter-transfer-tracker";
import { DrillTransferTracker } from "../../simulation/observers/drill-transfer-tracker";
import { EnableControlFactory } from "../sequence/interceptors/inserter-enable-control-factory";
import { ConfigurableEnableControlFactory, EntityEnableControlOverrideMap } from "../sequence/interceptors/configurable-enable-control-factory";
import { OutputCyclePlan, plannedTerminalSwingCount, plannedWithFractionalSwings } from "../sequence/cycle/output-cycle";
import { PrepareStep } from "../runner/steps/prepare-step";
import { DEFAULT_KICK_START_ITEMS, kickStartLoopingRecipes } from "../runner/cold-start";
import { DEFAULT_TAKER_ORDER, TakerOrder } from "../../simulation/competing-takers";
import { DeciderOrder } from "../decider-order";
import { WarmupStep } from "../runner/steps/warmup-step";
import { FullOutputChest, fullOutputChestsOf } from "../full-output-chests";
import { ExportShortfall, exportShortfallsOfWindowCycle, exportedItemsOf } from "../export-delivery";
import { simulationStateKey } from "../runner/steady-state";
import { stateKeyWithLanes } from "../runner/shared-lanes-key";
import { installOutputBeltOfOneCopy } from "../output-belt-run";
import { ContainerStorage } from "../../simulation/components/container-storage";
import type { SharedLane } from "../../state/shared-lane";
import { controlsKeyOf, InstalledControl, skipRepeatedTicks, warmUpRepeatOf } from "../runner/warm-up-repeat";
import { SimulateStep } from "../runner/steps/simulate-step";
import { RunnerStepType } from "../runner/steps/runner-step";
import { Logger, defaultLogger } from "../../common/logger";
import { FuelLevelRecorder, FuelLevelSeries, FuelPlan, fuelPlan } from "../fuel-view";
import { StockDetail, StockRecorder, StockRecording } from "../machine-stock";
import { TimelineRecorder, TimelineRecording, TimelineRecordingOptions } from "../timeline-recording";
import { clockCountsOneAt, DisturbanceTrialOptions, LossOutcome, runLossTrials } from "../disturbance-trial";
import { SerializableTransferHistory, serializeTransferHistory } from "../sequence/transfer-history-serializer";
import { StateTransitionHistory } from "../sequence/state-transition-history";
import { MachineFactsEntry } from "../insights";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { everyInputLaneIsDeadEnd, withEveryLaneEnd } from "../../entities/traits/lane-ends";
import { machineFactsOfEntity } from "../../entities/traits/machine-facts-of";
import { CompactStateTransitionHistory } from "../sequence/compact-history";
import { StateTransitionTracker } from "../../simulation/observers/state-transition-tracker";
import { DrillStateTracker, FactorioStateTracker } from "../../simulation/observers/factorio-state-tracker";
import type { EntityObserver, Observers, TickRecorder } from "../../simulation/observers/observer";
import { CraftingStatus, drillStatusOf, InserterPhase, inserterStatusOf, machineStatusOf } from "../../simulation/status-codes";
import { factorioInserterState, factorioMachineState } from "../../state/factorio-entity-state";
import type { TimeStudyWindowsReport } from "../candidates/time-study-windows";
import type { SearchReport } from "../candidates/search";
import { ClockBelt, SerializableClockWindows, backpressureHandTicks, fuelHandRoomTicks, fuelRoomTicks, laneHandRoomTicks, subtickClockForWindowCycle, withWindowsAtLeast, withWindowsLengthened } from "../clock";
import { ChestDrillClock, chestDrillClockLine, chestDrillWindows } from "../chest-drill-windows";
import type { TurnGroup } from "../turn-groups";
import type { SourceControl } from "../strategy-catalog";
import { AlwaysOnReason, AlwaysOnReasons, alwaysOnReasonsOf, classifyEntities } from "../enable-control-router";
import { canonicalKey, RUN_MEMO_MIN_TICKS, RunMemo, currentRunMemo, shortSampledStart } from "./run-memo";
import { MAX_SAMPLED_START_KEY_CHARACTERS, sampledStartInputs, type SampledStart } from "./sampled-start-memo";
import { beginShadow, countRunMemoHit, runsThatMakeWindows, tickLedgerOn, withSampledRunWork, withTickPurpose, type ShadowWatch, type WindowCycleWatch } from "../tick-ledger";
import { AS_BUILT_START_PHASES, AsBuiltRun, AsBuiltStabilityCheck, FREE_RUNNING_CHECK_TICKS, completedAsBuiltCheck, laneHandRoomTrial, runAsBuiltCheck, runClockOnBuild, trialWithLoopWindows } from "../trial";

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
    /** The computed LCM before any manual override from config.overrides.lcm */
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
 * Configuration for which steps should have debugging enabled.
 * By default, all steps have debugging disabled.
 */
export type DebugSteps = {
    [K in RunnerStepType]?: boolean;
};

/**
 * Options for blueprint generation.
 */
export interface GenerateClockOptions {
    /** Debug settings provider (defaults to disabled) */
    debug?: MutableDebugSettingsProvider;
    /** Configuration for which steps should have debugging enabled */
    debug_steps?: DebugSteps;
    /** Logger for output messages (defaults to console) */
    logger?: Logger;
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
     * Set by the swing backoff on the counts it tries after the first one, where it makes the planned clock
     * (generateClockWithSwingBackoff with generateClockForConfig), and read by the planned clock's generator only, which takes it off before it makes or checks anything: where the planning run of
     * such a count does not hold and no maker of the planned clock can make a clock that holds from it, the clock is not
     * checked as built, since its verdict is false either way (see `noPlannedMakerCanHold`). Absent, never false.
     */
    backoff_count?: true;
}

/** What a machine holds when a run starts: see GenerateClockOptions.start_stock */
export interface MachineStartStock {
    /** Ingredients and products by item name; an item that is not named keeps what filling the machine left */
    items: Record<string, number>;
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

/** Whether a run plans with fractional swings (RunOptions.fractional_swings), as the trials of a clock pass it on */
export type FractionalSwings = Pick<RunOptions, "fractional_swings" | "exact_window_cycle">;

/**
 * How a run of a clock planned on this cycle is planned: with fractional swings where the cycle was (the "Fractional
 * swings" alternative), else as every other run
 */
export function fractionalSwingsOf(output_cycle_plan: OutputCyclePlan, period?: Ratio): FractionalSwings {
    return { ...(plannedWithFractionalSwings(output_cycle_plan) && { fractional_swings: true }), ...(period && { exact_window_cycle: period }) };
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
    /** The verified period of the clock under trial, when it comes from a rate pair. */
    exact_window_cycle?: Ratio;
    /**
     * Plan the build's crafting cycle with fractional swings (GenerateClockOptions.fractional_swings): asked for by the
     * planning runs of that alternative, and by every run of a clock planned so (`fractionalSwingsOf`)
     */
    fractional_swings?: true;
    /**
     * Hold each output inserter whose hand its machine fills only after the window it gets otherwise to its planned hand
     * alone, from the window cycle's start until the hand is full, and run the chest-fed inputs of its machine that one
     * window cannot feed on their latch alone (`EnableControlFactory`): asked for by the second planning run of
     * `unclockedRun` only, where the first falls short. Such a run also counts its output over its warm-up's repeat
     * (`BuildRun.late_output_hands_check`).
     */
    fill_late_output_hands?: true;
    /** Debug settings provider (defaults to disabled) */
    debug?: MutableDebugSettingsProvider;
    /** Configuration for which steps should have debugging enabled */
    debug_steps?: DebugSteps;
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
    start_containers?: Record<string, Record<string, number>>;
    /** Initial lane phases for a simulation trial; transient stock state, separate from saved config geometry. */
    moving_pickup_phases?: MovingPickupPhases;
    /**
     * Run the output belt the config states (`output_belt`, crafting/output-belt-run.ts) in place of each drop tile's own lane,
     * from the run's start: a run of a clock's windows does (`runClockOnBuild`). A run of the copies puts it in with the lanes
     * they share (`installSharedLanes`) and never here.
     */
    output_belt?: boolean;
    /**
     * Called with the context of a run from a cold start (`cold_start`), once it is built and before its first tick, and
     * not with the context the plan is made on: for a reader that puts something into the run (the lanes the copies
     * share, `installSharedLanes`, or a recorder of what the inserters did)
     */
    on_context?: (context: SimulationContext) => void;
    /**
     * The copies of the build a run from a cold start (`cold_start`) holds besides the config's own (build-copies.ts): the
     * plan is made on the config, and each copy's inserters and drills run on the controls of the config's own
     */
    build_copies?: BuildCopies;
    /**
     * The lanes a run of the copies shares (`runOnSharedLanes`), which the context's states do not hold: filled by
     * `on_context` before the first tick, and keyed with the state where the warm-up looks for a repeat (`stateKeyWithLanes`)
     */
    shared_lanes?: { readonly lanes: readonly { readonly lane: SharedLane }[] };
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
    /**
     * Ask `goOn` at the end of each of these counts of window cycles of the recorded run, all fewer than
     * `simulate_window_cycles` and in rising order: once each, after the last tick that a run made for that many window
     * cycles runs, the window cycles of its stability check's repeat (`checkOutput`) included. Up to there the run has
     * run what that shorter run runs. Where it answers false the recorded run ends there; the stability check then runs
     * its repeat on, so a reader reads the run in `goOn`, not after it. For a run something is put into (`on_context`),
     * whose reader reads it at each end: no memo shares such a run.
     */
    go_on_at?: { window_cycles: readonly number[]; goOn: (window_cycles: number) => boolean };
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
    /**
     * The context the run ticked, still on the enable controls it ran with (a kept run keeps them and what they close
     * over: the plan, its factories and the tick provider), without the observers that fed the histories
     */
    simulation_context: SimulationContext;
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
    /** The transfers of the recorded run, as the windows of the plan are read off them */
    final_history: InventoryTransferHistory;
    /** The state transitions of the recorded run, sealed when it ended */
    state_transition_history: CompactStateTransitionHistory;
    fuel_levels: FuelLevelSeries[] | undefined;
    machine_stock: StockRecording | undefined;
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
    return runBuildFrom(config, withTheStartOf(config, asked));
}

function runBuildFrom(configuration: Config, options: RunOptions): BuildRun {
    const memo = currentRunMemo();
    // below the run memo: a run it hands out again is not made, by either simulator (run-backend.ts, off by default)
    const kept = memo !== undefined && RunMemo.accepts(options);
    // where the memo may keep the run (by its ticks), the backend makes it whole: a kept run is handed to any later caller
    const made = () => {
        // the core answers a run with no check of the config: a config TypeScript's run refuses is refused before the core is asked
        if (coreModeBackend() !== undefined) assertTheRunChecks(configuration);
        return backendRun(configuration, options, () => simulateBuild(configuration, options),
            run => corpusFieldValues(run, serializeInserterClocks), RUN_DERIVATIONS,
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
 * The checks of the config a TypeScript run makes before it simulates (`recordedBuildOf`'s, in its order) and when it plans
 * (`outputsOfBuild`: the target, its machines and the setpoint they can reach), from the config and its entities alone.
 * Throws as the TypeScript run throws, for a run the core makes. On every run, as TypeScript's: a caller may change the
 * config object between runs.
 */
function assertTheRunChecks(config: Config): void {
    assertOutputTransferGenerationSupported(config);
    assertInserterCoverage(config);
    validateCopies(config);
    assertFlowAlongCopySpacing(config);
    assertFeasible(config);
    outputsOfBuild(config, createEntityRegistryFromConfig(config));
}

/** What the run backend's result builder takes from this module (plan/core-result.ts), read when a run is made */
const RUN_DERIVATIONS = {
    trialRunOf: (run: BuildRun) => trialRunOf(run),
    alwaysEnabledByConfig: (config: Config) => alwaysEnabledByConfig(config),
    setFractionalStart: (output_cycle_plan: OutputCyclePlan, start: Fraction) => setFractionalStart(output_cycle_plan, start),
};

const sampled_options = new Set(["cold_start", "fill_start", "output_belt", "window_cycle_ticks", "factorio_states", "fractional_swings"]);

/** The output-only answer of a sampled main-counter start. Its caller has already quieted the trial logger. */
export function measureSampledStart(configuration: Config, asked: RunOptions, start: SampledStart): SimulationStabilityCheck {
    const options = withTheStartOf(configuration, asked);
    const eager = () => trialRunOf(runBuildFrom(configuration, options)).stability_check;
    const memo = currentRunMemo();
    if (memo?.sampled_starts === undefined || memo.min_ticks !== RUN_MEMO_MIN_TICKS || fillsAreObserved() || makerLogOn()
        || !RunMemo.accepts(options) || options.cold_start !== true) return eager();
    const { logger, ...read } = options;
    if (logger === undefined || !Object.keys(read).every(key => sampled_options.has(key))) return eager();
    const input = sampledStartInputs(start, configuration, read);
    const key = input === null ? null : canonicalKey(input);
    if (key === null || key.length > MAX_SAMPLED_START_KEY_CHARACTERS) return eager();
    if (!start.save) return memo.sampled_starts.get(start.owner, key) ?? eager();

    let error_logged = false;
    const logged = { ...logger, error(message: string) { error_logged = true; logger.error(message); } };
    const prior_hits = memo.hits;
    const { result, ticks } = withSampledRunWork(() => {
        const run = runBuildFrom(configuration, { ...options, logger: logged });
        return { answer: trialRunOf(run).stability_check, requested: run.ticks_simulated };
    });
    if (!error_logged && prior_hits === memo.hits && shortSampledStart(result.requested, ticks)) {
        memo.sampled_starts.save(start.owner, key, result.answer);
    }
    return result.answer;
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

/** The options `runBuild` enters the run seam with (the start rule, `withTheStartOf`): for a hook above the seam (run-backend.ts) */
export function seamOptionsOf(config: Config, asked: RunOptions): RunOptions {
    return withTheStartOf(config, asked);
}

function simulateBuild(config: Config, options: RunOptions): BuildRun {
    const debug = options.debug ?? DebugSettingsProvider.mutable();
    const debug_steps = options.debug_steps ?? {};
    const logger = options.logger ?? defaultLogger;

    const planned_build = recordedBuildOf(config, options, debug, logger);
    const { simulation_context } = planned_build;
    // a target that counts an item destroyed is planned by arithmetic, with no crafts counted: such a build starts as
    // its staged scaffold does, and never fills up (what is brought in is destroyed)
    if (config.setpoint.counts !== "destroyed") {
        prepareBuild(planned_build, debug, debug_steps, logger);
    }

    const planned_cycle = planOutputCycle(config, simulation_context, logger, options.fractional_swings === true);
    const { output_cycle_plan, all_output_inserters } = planned_cycle;
    setUpTheStart(simulation_context, planned_cycle.output_machine_state_machines, options, logger);

    const swing_counts = output_cycle_plan.entity_transfer_map;
    const transfer_plan = planTransfers(config, output_cycle_plan, simulation_context, logger);
    // a staged scaffold starts with nothing in its machines: the plan stands, the build is made anew and seeded
    const build = options.cold_start
        ? (options.fill_start === true ? backpressureBuildOf(config, options, output_cycle_plan, transfer_plan.recipe_lcm, debug, logger) : coldBuildOf(config, options, debug, logger))
        : planned_build;
    // a run from a start of its own (what a recording held, the output kept) has its output belt from that start
    if (!options.cold_start) withTheOutputBelt(simulation_context, config, options);
    const controlled = withEnableControls(config, build, output_cycle_plan, transfer_plan.recipe_lcm, logger,
        options.counter_runs_through === true, options.exact_window_cycle, options.fill_late_output_hands === true);
    const { duration, warmup_window_cycle } = runWindowCyclesOf(output_cycle_plan, transfer_plan.recipe_lcm, options, logger, window_cycle_ticks => {
        // A shared final chest's reported count aggregates several machines. Planner overrides are per machine.
        const terminal_swing_count = config.setpoint.counts === "destroyed"
            ? plannedOutputSwingCount(output_cycle_plan, planned_cycle.output_inserters,
                new Set(all_output_inserters.map(state => state.inserter.entity_id.id)))
            : plannedTerminalSwingCount(output_cycle_plan);
        assert(terminal_swing_count !== undefined, "The crafting plan has no terminal-count arithmetic provenance.");
        const whole_made = config.setpoint.counts !== "destroyed" && options.fractional_swings !== true
            && options.window_cycle_ticks === undefined && options.timeline_recording?.window_cycle_ticks === undefined;
        return new ClockWindowCycleLimitError({ terminal_swing_count, base_cycle_ticks: output_cycle_plan.total_duration_ticks.toDecimal(),
            computed_lcm: transfer_plan.computed_lcm, effective_lcm: transfer_plan.recipe_lcm,
            window_cycle_ticks, limit_ticks: SIMULATION_BUDGET_TICKS }, whole_made
            ? { config_json: JSON.stringify(config), terminal_swing_count } : undefined);
    });

    // the shadow of the tick ledger: only where a ledger is open; it reads the outputs and changes nothing
    const shadow = tickLedgerOn() ? shadowOfOutputs(build, all_output_inserters, duration, warmup_window_cycle) : undefined;
    const shared_lanes = options.shared_lanes?.lanes.map(it => it.lane) ?? [];
    // a run with its late output hands filled counts its output over the repeat its warm-up proves, back from the end of the
    // recorded window cycle: what its output inserters had dropped at each window cycle's start is kept as the warm-up runs
    const output_drops = options.fill_late_output_hands === true ? outputDropsOf(build, all_output_inserters, duration) : undefined;
    const warmup = warmUp(config, build, controlled, duration, warmup_window_cycle, shared_lanes, debug, debug_steps, logger, shadow, output_drops?.watch);
    const repeat_window_cycles = warmup.repeat_window_cycles;
    const repeat_bin = options.detect_repeat === true && (options.simulate_window_cycles ?? 1) > 1 ? provenRepeatBin(config, duration.ticks, duration.exact_ticks) : null;
    const simulated = simulate(build, controlled, all_output_inserters, duration, options, debug, debug_steps, logger, repeat_bin, shadow, repeat_window_cycles);
    shadow?.finish();
    // what the output inserters had dropped when the recorded window cycle ended, before anything counts on from it
    const dropped_at_recorded_end = output_drops?.dropped();
    // the recorded run is over: what it recorded is sealed once, and the run, the memo and every result share that copy
    const state_transition_history = build.state_transition_history.seal(build.simulation_context.entity_registry, simulated.recorded_duration.ticks);
    const final_history = finalHistoryOf(build, output_cycle_plan, all_output_inserters, duration, logger);
    const output = checkOutput(build, planned_cycle, transfer_plan.recipe_lcm, duration, simulated, final_history, repeat_window_cycles, logger);
    const late_output_hands_check = options.fill_late_output_hands === true
        ? lateOutputHandsCheckOf(planned_cycle, transfer_plan.recipe_lcm, duration, output, output_drops!, dropped_at_recorded_end!, warmup, logger)
        : undefined;
    const terminal_branches = neverBlockingBranchesOf(build.simulation_context.entity_registry, traitsOf(config), output_cycle_plan.entity_transfer_map,
        transfer_plan.recipe_lcm, new Set(all_output_inserters.map(it => it.inserter.entity_id.id)));
    const disturbance_trial = disturbanceTrialOf(config, build, controlled, simulated, options, logger, terminal_branches);
    // the run is over: the contexts it hands back keep their machines' states, and no longer the observers that fed the
    // histories (which would keep the raw transfers and transitions of the run alive for as long as the run is kept)
    // (the planned build's context is the run's own, except on a cold start, which runs a build made anew)
    detachHistoryObservers(build, ...new Set([simulation_context, build.simulation_context]));
    const pickups_from_the_take = build.pickup_leads?.given ?? 0;

    return {
        clock_tick_at_start: warmup.ticks_run,
        every_clock_runs_through: controlled.resettable_registry.everyOneRunsThroughSteps(),
        simulation_context: build.simulation_context,
        target_production_rate: planned_cycle.target_production_rate,
        // the planned outputs as their entities (`RunOutputCycle`): the run's states stay inside it
        output_machine_state_machines: planned_cycle.output_machine_state_machines.map(it => it.machine_state.machine),
        output_inserters: planned_cycle.output_inserters.map(it => it.inserter),
        all_output_inserters: all_output_inserters.map(it => it.inserter),
        output_inserter_ids: output.output_inserter_ids,
        output_cycle_plan,
        swing_counts,
        recipe_lcm: transfer_plan.recipe_lcm,
        computed_lcm: transfer_plan.computed_lcm,
        serializable_transfer_plan: transfer_plan.serializable_transfer_plan,
        crafting_shares: controlled.crafting_shares,
        always_enabled_by_config: controlled.always_enabled_by_config,
        inserter_clocks: controlled.inserter_clocks,
        duration,
        recorded_duration: simulated.recorded_duration,
        ticks_simulated: warmup_window_cycle.ticks + simulated.recorded_duration.ticks,
        state_repeat: simulated.state_repeat,
        final_history,
        state_transition_history,
        fuel_levels: simulated.fuel_levels,
        machine_stock: simulated.machine_stock,
        ...(simulated.output_dropped_at_first_tick !== undefined && {
            output_dropped_at_first_tick: simulated.output_dropped_at_first_tick,
        }),
        // the warm-up counts in full where it stopped at a repeating state: the recording is of the window cycle after it
        timeline_recording: (options.timeline_recording?.settle_window_cycles !== undefined || options.timeline_recording?.settle_ticks !== undefined) && simulated.timeline_recording
            ? { ...simulated.timeline_recording, ticks_before_recording: warmup_window_cycle.ticks } : simulated.timeline_recording,
        stability_check: output.stability_check,
        total_expected_output: output.total_expected_output,
        used_terminal_swing_count: output.used_terminal_swing_count,
        disturbance_trial,
        pickups_from_the_take,
        late_output_hands: controlled.late_output_hands,
        ...(late_output_hands_check !== undefined && { late_output_hands_check }),
    };
}

/**
 * A build with what records its run. The recorded ticks count from `relative_tick.start`, which a step that starts
 * the count again moves on.
 */
interface RecordedBuild {
    simulation_context: SimulationContext;
    relative_tick: { start: number };
    relative_tick_provider: TickProvider;
    inventory_transfer_history: InventoryTransferHistory;
    state_transition_history: StateTransitionHistory;
    /** The observers of inserters, machines and drills that only feed the two histories */
    history_observers: ReadonlySet<object>;
    /** Where the pickups of belt-fed inserters count from; null with "entry" */
    pickup_leads: PickupStartAtTheTake | null;
}

/** Takes the observers that only feed the two histories off every entity of these contexts */
function detachHistoryObservers(build: RecordedBuild, ...contexts: SimulationContext[]): void {
    for (const context of contexts) {
        for (const inserter of context.inserters) {
            inserter.observers.remove(build.history_observers);
        }
        for (const machine of context.machines) {
            machine.observers.remove(build.history_observers);
        }
        for (const drill of context.drills) {
            drill.observers.remove(build.history_observers);
        }
    }
}

/** The simulation of a config, with the debug, transfer and state observers on every entity; nothing is recorded yet */
function recordedBuildOf(config: Config, options: RunOptions, debug: MutableDebugSettingsProvider, logger: Logger, copies?: BuildCopies): RecordedBuild {
    // Validate inserter coverage before building the entity graph.
    // Throws InserterCoverageError if any machine ingredient or output lacks an inserter.
    assertOutputTransferGenerationSupported(config);
    assertInserterCoverage(config);
    // Throws where an inserter is out of the scope a build of copies needs; a config of several identical units is clocked as given.
    validateCopies(config);
    // Throws FlowAcrossCopySpacingError if a belt states that its items move across the copy spacing, on a lane the copies share.
    assertFlowAlongCopySpacing(config);
    // Throws FeasibilityError if no clock can carry the target (crafting/feasibility/), before any simulation.
    assertFeasible(config);

    // Initialize simulation context
    const simulation_context = SimulationContext.fromConfig(config, copies);
    simulation_context.competing_takers_order = options.competing_takers_order ?? DEFAULT_TAKER_ORDER;
    if (options.moving_pickup_phases) simulation_context.initializeMovingPickupPhases(options.moving_pickup_phases);

    simulation_context.machines
        .map(it => it.machine_state.machine)
        .forEach(machine => Machine.printMachineFacts(machine, logger));

    const relative_tick_provider = new RelativeTickProvider(simulation_context.tick_provider);
    const relative_tick = relative_tick_provider;

    // The observers, debug output first. Debugging is only switched on for the steps debug_steps names (see
    // withDebugFor): without any, the debug observers would log nothing and only cost time every tick.
    if (Object.values(options.debug_steps ?? {}).some(Boolean)) {
        new DebugObserverFactory(relative_tick_provider, debug).attachTo(simulation_context);
    }
    const { inventory_transfer_history, state_transition_history, history_observers, pickup_leads } =
        attachHistoryObservers(simulation_context, relative_tick_provider, options.factorio_states ?? true, options.pickup_start ?? "take");
    inventory_transfer_history.recording = false;
    state_transition_history.recording = false;

    logger.log(`Created simulation context with ${simulation_context.machines.length} machines and ${simulation_context.inserters.length} inserters.`);

    return { simulation_context, relative_tick, relative_tick_provider, inventory_transfer_history, state_transition_history, history_observers, pickup_leads };
}

/**
 * The same build with nothing in it, as a staged scaffold is when its clock starts: no ingredient, product or fuel in a
 * machine, every bar and hand empty, and the chests and belts that feed it the supplies they always are. A recipe that
 * makes its own ingredient is given `overrides.kick_start_items` of it once (see `kickStartLoopingRecipes`).
 */
function coldBuildOf(config: Config, options: RunOptions, debug: MutableDebugSettingsProvider, logger: Logger): RecordedBuild {
    return withTheColdStart(recordedBuildOf(config, options, debug, logger, options.build_copies), config, options);
}

function withTheColdStart(build: RecordedBuild, config: Config, options: RunOptions): RecordedBuild {
    kickStartLoopingRecipes(build.simulation_context, config.overrides?.kick_start_items ?? DEFAULT_KICK_START_ITEMS);
    withTheOutputBelt(build.simulation_context, config, options);
    options.on_context?.(build.simulation_context);
    return build;
}

/**
 * The output belt the config states, in a run of its own build (`installOutputBeltOfOneCopy`), before its first tick. A run of
 * the copies puts it in with the lanes they share (`installSharedLanes`, from its `on_context`).
 */
function withTheOutputBelt(context: SimulationContext, config: Config, options: RunOptions): void {
    if (options.output_belt === true && options.build_copies === undefined) installOutputBeltOfOneCopy(context, config);
}

/**
 * The backpressure start of ruling 60 (`overrides.judged_start`), for a run that judges a clock: the build anew, run with
 * every clocked inserter and drill off and every other one on until the part nothing clocks repeats (`BackpressureFillStep`),
 * then every machine that makes its own ingredient is given its kick start, and the clock starts. Inserters on fuel clocks of
 * their own stay on in the fill; the inserters of a loop are off in it. A later copy's inserter or drill is held with its twin.
 *
 * - A run with nothing clocked is its own fill: it starts as the cold start does.
 * - A run read by an `on_context` reader or made of copies has the readers put in before the fill, as the cold start puts them
 *   in before its first tick (the shared lanes go in at tick 0), so that they see the fill as they see a warm-up; the fill then
 *   ends at a whole number of window cycles, so that the tick a reader sees is the tick of the clock. Where the window cycle is
 *   not a whole number of ticks that cannot be done, and such a run keeps the cold start.
 * - Whatever the run is, the fill ends at the lane phase the cold start has at its tick 0 (`BackpressureFillStep`).
 */
function backpressureBuildOf(config: Config, options: RunOptions, output_cycle_plan: OutputCyclePlan, recipe_lcm: number,
    debug: MutableDebugSettingsProvider, logger: Logger): RecordedBuild {
    const window_cycle_ticks = options.window_cycle_ticks ?? OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm);
    const build = recordedBuildOf(config, options, debug, logger, options.build_copies);
    const { simulation_context } = build;
    const held_off = heldOffByTheClock(config, simulation_context, OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm));
    if (held_off.size === 0) {
        reportFill({ window_cycle_ticks, held_off: 0, kept_cold: "nothing_clocked" });
        return withTheColdStart(build, config, options);
    }
    const read = options.on_context !== undefined || options.build_copies !== undefined;
    if (read && !Number.isInteger(window_cycle_ticks)) {
        reportFill({ window_cycle_ticks, held_off: held_off.size, kept_cold: "fractional_window_cycle" });
        return withTheColdStart(build, config, options);
    }
    withTheOutputBelt(simulation_context, config, options);
    options.on_context?.(simulation_context);
    const fill = new BackpressureFillStep(simulation_context, held_off, read ? window_cycle_ticks : 1).execute();
    if (fill.end === "cap") {
        logger.warn(`The fill of the backpressure start did not settle in ${fill.ticks} ticks; the clock starts from where it stands. Lines still changing: ${fill.changing?.join(", ")}`);
    }
    kickStartLoopingRecipes(simulation_context, config.overrides?.kick_start_items ?? DEFAULT_KICK_START_ITEMS);
    reportFill({ window_cycle_ticks, held_off: held_off.size, fill });
    build.inventory_transfer_history.clear();
    build.relative_tick.start = simulation_context.tick_provider.getCurrentTick();
    return build;
}

/**
 * The inserters and drills a clock holds in a run on clock windows, by the id the config gives them: those with a clocked
 * control (`overrides.enable_control.mode` CLOCKED) but the fuel inserters on a clock of their own, and the inserters of a loop
 */
function heldOffByTheClock(config: Config, simulation_context: SimulationContext, window_cycle_ticks: number): Set<string> {
    const registry = simulation_context.entity_registry;
    const own_clock = new Set(Array.from(unplannedInserterClocks(registry, window_cycle_ticks, undefined, undefined, alwaysEnabledByConfig(config)))
        .filter(([, clock]) => clock.own_clock).map(([id]) => id));
    const held = new Set<string>(loopInserters(registry).map(inserter => inserter.entity_id.id));
    config.inserters.forEach((inserter, index) => {
        const id = EntityId.forInserter(inserter.id ?? index + 1).id;
        if (!own_clock.has(id) && inserter.overrides?.enable_control?.mode === "CLOCKED") held.add(id);
    });
    for (const drill of config.drills?.configs ?? []) {
        if (drill.overrides?.enable_control?.mode === "CLOCKED") held.add(EntityId.forDrill(drill.id).id);
    }
    return held;
}

/** Runs a step with debugging on when `debug_steps` asks for it for that step, and turns it off after */
function withDebugFor<T>(debug: MutableDebugSettingsProvider, debug_steps: DebugSteps, step: RunnerStepType, run: () => T): T {
    if (debug_steps[step]) {
        debug.enable();
    } else {
        debug.disable();
    }
    const result = run();
    debug.disable();
    return result;
}

/** Step 1: runs the build until every machine is output blocked; the recorded ticks count from there */
function prepareBuild(build: RecordedBuild, debug: MutableDebugSettingsProvider, debug_steps: DebugSteps, logger: Logger): void {
    const { simulation_context, inventory_transfer_history } = build;
    logger.log("Pre loading all machines until output blocked...");
    logger.log("Executing Prepare Step");
    withDebugFor(debug, debug_steps, RunnerStepType.PREPARE, () => {
        const prepare_step = new PrepareStep(simulation_context);
        prepare_step.execute();

        inventory_transfer_history.clear();
        build.relative_tick.start = simulation_context.tick_provider.getCurrentTick();
    });
}

/** Empties the output machines (unless kept) and puts in what the machines hold at the start, when one is given */
function setUpTheStart(
    simulation_context: SimulationContext,
    output_machine_state_machines: CraftingMachineArchetype[],
    options: RunOptions,
    logger: Logger,
): void {
    // Clear final output machine buffers to prevent OUTPUT_FULL during simulation start
    // This is especially important for fractional swing scenarios where the machine
    // produces slightly more than what gets cleared per sub-cycle
    logger.log("Clearing final output machine buffers before the warm-up...");
    output_machine_state_machines.filter(() => !options.keep_output_buffers).forEach(machine_sm => {
        const machine_state = machine_sm.machine_state;
        const output_item = machine_state.machine.output.item_name;
        const current_qty = machine_state.inventoryState.getQuantity(output_item);
        if (current_qty > 0) {
            logger.log(`  Clearing ${current_qty} ${output_item} from ${machine_state.machine.entity_id}`);
            machine_state.inventoryState.setQuantity(output_item, 0);
        }
    });

    if (options.start_stock) {
        for (const { machine_state } of simulation_context.machines) {
            const start = options.start_stock[machine_state.machine.entity_id.id];
            if (start === undefined) {
                continue;
            }
            for (const [item_name, quantity] of Object.entries(start.items)) {
                machine_state.ingress.ingredientInventory(item_name).setQuantity(item_name, quantity);
            }
            machine_state.craftingProgress.progress = start.crafting_progress ?? machine_state.craftingProgress.progress;
            machine_state.bonusProgress.progress = start.bonus_progress ?? machine_state.bonusProgress.progress;
            machine_state.pendingOutput = 0;
        }
        for (const { inserter_state } of simulation_context.inserters) {
            if (inserter_state.held_item !== null) {
                inserter_state.inventoryState.removeQuantity(inserter_state.held_item.item_name, inserter_state.held_item.quantity);
                inserter_state.held_item = null;
            }
        }
    }
    for (const [entity_id, items] of Object.entries(options.start_containers ?? {})) {
        const state = simulation_context.state_registry.getAllStates().find(it => it.entity_id.id === entity_id);
        assert(state !== undefined && ContainerStorage.is(state), `${entity_id} is not a container of the build`);
        for (const [item_name, quantity] of Object.entries(items)) {
            const held = state.getCurrentQuantity(item_name);
            if (held > quantity) state.take(item_name, held - quantity);
            else if (held < quantity) state.insert(item_name, quantity - held);
        }
    }
    if (options.start_hands) {
        for (const { inserter_state } of simulation_context.inserters) {
            const hand = options.start_hands[inserter_state.entity_id.id];
            if (hand === undefined || hand.quantity <= 0) {
                continue;
            }
            inserter_state.held_item = { item_name: hand.item_name, quantity: hand.quantity };
            inserter_state.inventoryState.addQuantity(hand.item_name, hand.quantity);
        }
    }

    logger.log("All machines are output blocked.");
    simulation_context.machines.forEach(it => {
        MachineState.print(it.machine_state, logger);
    });
}

/** The transfer plan of the crafting cycle (see `transferPlanOf`), with its swing counts and distributions logged */
function planTransfers(config: Config, output_cycle_plan: OutputCyclePlan, simulation_context: SimulationContext, logger: Logger): TransferPlan {
    EntityTransferCountMap.print(output_cycle_plan.entity_transfer_map, logger);
    const transfer_plan = transferPlanOf(config, output_cycle_plan, simulation_context.entity_registry);
    logger.log(`Simulation context ingredient LCM: ${transfer_plan.recipe_lcm}`);

    logger.log("\n--- Swing Distributions ---");
    if (output_cycle_plan.swing_distribution) {
        for (const [entityId, dist] of output_cycle_plan.swing_distribution.entries()) {
            logger.log(`Entity "${entityId}":`);
            logger.log(`  Total swings: ${dist.total_swings}`);
            logger.log(`  Swings per sub-cycle: [${dist.swings_per_subcycle.join(', ')}]`);
        }
    } else {
        logger.log("No swing distribution");
    }
    return transfer_plan;
}

/**
 * What putting a build's inserters and drills on their enable controls adds to it (its own context is swapped in place,
 * `withEnableControls`): what resets the controls, and the clocks of the inserters outside the plan
 */
interface ControlledBuild {
    /** Resets every enable control as a step starts */
    resettable_registry: ResettableRegistry;
    crafting_shares: Map<string, number>;
    always_enabled_by_config: Set<string>;
    inserter_clocks: Map<string, InserterClock>;
    /** The control each inserter and drill was put on, in the order of the context's lists */
    installed_controls: InstalledControl[];
    /** The output inserters whose hand their machine fills only after the window they get otherwise (`EnableControlFactory`) */
    late_output_hands: ReadonlySet<string>;
}

/**
 * Puts every inserter and drill of the build's context on its enable control, in place (same-tick rule 12): the
 * config's override where it has one, the one the plan makes for it otherwise.
 */
function withEnableControls(
    config: Config,
    build: RecordedBuild,
    output_cycle_plan: OutputCyclePlan,
    recipe_lcm: number,
    logger: Logger,
    /** Whether a clock of the game of a p/q-tick window cycle runs through too, where they run through (`RunOptions.counter_runs_through`) */
    counter_runs_through: boolean = false,
    trial_window_cycle?: Ratio,
    /** Hold the output inserters whose hand is filled late to their planned hand alone (`RunOptions.fill_late_output_hands`) */
    fill_late_output_hands: boolean = false,
): ControlledBuild {
    const { simulation_context, relative_tick_provider } = build;
    // the clocks of the game (an inserter's own clock, a configured clocked control) run on through the start of a later
    // step of a run, as they do in the game, where nothing restarts them when a recording starts: they count the context's
    // own ticks (the clocks of a whole-tick window cycle, `runThroughTicks`)
    const game_tick_provider = simulation_context.tick_provider;
    // a clock of a p/q-tick window cycle answers in whole 1/q ticks
    const exact_subtick_positions = true;

    // Create resettable registry for centralized reset management
    const resettable_registry = new ResettableRegistry();

    // Build enable control override map from config
    const enable_control_override_map = buildEnableControlOverrideMap(config);

    // Create configurable enable control factory for user overrides
    const configurable_enable_control_factory = new ConfigurableEnableControlFactory(
        enable_control_override_map,
        relative_tick_provider,
        output_cycle_plan,
        resettable_registry,
        simulation_context.state_registry,
        game_tick_provider,
        exact_subtick_positions,
        counter_runs_through,
        trial_window_cycle,
    );

    // Fuel is not part of the plan, so the fuel inserters swing on clocks of their own that repeat within the window cycle
    const crafting_shares = plannedCraftingShares(simulation_context.entity_registry, output_cycle_plan);
    // The fuel clocks of the planning run are made from the crafting share of the plan. The exported ones are made
    // from what a run of the exported clock burns, once its windows are known: see settledFuelClocks.
    const always_enabled_by_config = alwaysEnabledByConfig(config);
    const inserter_clocks = unplannedInserterClocks(
        simulation_context.entity_registry,
        OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm),
        crafting_shares,
        undefined,
        always_enabled_by_config,
    );

    // Create automatic enable control factory
    const enable_control_factory = new EnableControlFactory(
        simulation_context.state_registry,
        output_cycle_plan,
        relative_tick_provider,
        resettable_registry,
        logger,
        inserter_clocks,
        game_tick_provider,
        exact_subtick_positions,
        counter_runs_through,
        fill_late_output_hands,
    );

    // Swap the controls of the build's context, in place
    // Route to configurable factory if override mode is not AUTO, otherwise use automatic factory
    // a later copy's inserter or drill runs on the control of the config's own (build-copies.ts); a condition reads the
    // copy's own entities; what each is put on is kept for the warm-up's proof of a repeat (`warmUpRepeatOf`)
    const installed_controls: InstalledControl[] = [];
    const install = (entity_id: EntityId, control: InstalledControl["control"]) => {
        installed_controls.push({ control, override: enable_control_override_map.get(entity_id.id) });
        return control;
    };
    simulation_context.useControls({
        drill: (drill_state) => {
            const entity_id = twinOf(drill_state.entity_id);
            if (configurable_enable_control_factory.hasOverride(entity_id)) {
                const override_mode = configurable_enable_control_factory.getOverrideOrThrow(entity_id).mode;
                logger.log(`Using configurable override for drill ${drill_state.entity_id.id} with mode ${override_mode}`);
                return install(entity_id, configurable_enable_control_factory.createForEntityId(entity_id));
            }
            return install(entity_id, enable_control_factory.createForEntityId(entity_id));
        },
        inserter: (inserter_state) => {
            const entity_id = twinOf(inserter_state.entity_id);
            if (configurable_enable_control_factory.hasOverride(entity_id)) {
                const override_mode = configurable_enable_control_factory.getOverrideOrThrow(entity_id).mode;
                logger.log(`Using configurable override for inserter ${inserter_state.entity_id.id} with mode ${override_mode}`);
                return install(entity_id, configurable_enable_control_factory.createForEntityId(entity_id, inserter_state.inserter));
            }
            return install(entity_id, enable_control_factory.createForEntityId(entity_id));
        }
    });

    return { resettable_registry, crafting_shares, always_enabled_by_config, inserter_clocks, installed_controls,
        late_output_hands: enable_control_factory.late_output_hands };
}

/** How long a build runs: the window cycle of the clock, and the warmup before it */
interface RunWindowCycles {
    duration: Duration;
    warmup_window_cycle: Duration;
}

/**
 * The shadow of a run's warm-up (`tick-ledger.ts`): what each output inserter has dropped is read at the end of every whole window
 * cycle of the warm-up and of the judged cycle, which is the first window cycle of the recorded run
 */
function shadowOfOutputs(build: RecordedBuild, all_output_inserters: InserterState[], duration: Duration, warmup_window_cycle: Duration): ShadowWatch | undefined {
    const output_states = build.simulation_context.inserters
        .map(it => it.inserter_state)
        .filter(state => all_output_inserters.some(os => os.inserter.entity_id.id === state.entity_id.id));
    return beginShadow(duration.ticks, Math.floor(warmup_window_cycle.ticks / duration.ticks), output_states.length, () => output_states.map(state => state.items_dropped));
}

export const DEFAULT_WARMUP_WINDOW_CYCLES = 10;

/** The window cycle of the plan and the warmup, shortened where a long window cycle would take it past SIMULATION_BUDGET_TICKS */
function runWindowCyclesOf(output_cycle_plan: OutputCyclePlan, recipe_lcm: number, options: RunOptions, logger: Logger,
    overLimit: (window_cycle_ticks: number) => ClockWindowCycleLimitError): RunWindowCycles {
    const override = options.window_cycle_ticks ?? options.timeline_recording?.window_cycle_ticks;
    const exact = output_cycle_plan.production_rate.exact_setpoint;
    const period = options.exact_window_cycle ? fractionOf(options.exact_window_cycle)
        : exact && override === undefined ? composedPeriod(output_cycle_plan.total_duration_ticks, recipe_lcm, exact) : undefined;
    const duration = Duration.ofTicks(override ?? period?.toDecimal() ?? OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm));
    if (period) duration.exact_ticks = ratioOf(period);
    const over_limit = period ? periodAtLimit(period, SIMULATION_BUDGET_TICKS, true) : duration.ticks >= SIMULATION_BUDGET_TICKS;
    if (Number.isFinite(duration.ticks) && duration.ticks > 0 && over_limit) throw overLimit(duration.ticks);
    assert(Number.isFinite(duration.ticks) && duration.ticks > 0 && !over_limit, `Window cycle time of ${duration.ticks} ticks exceeds maximum allowed ${SIMULATION_BUDGET_TICKS} ticks`);
    // a recording of a settled window cycle runs the build that long from its cold start, as the long run of the clock does
    const requested_warmup_window_cycles = Math.max(options.warmup_window_cycles ?? DEFAULT_WARMUP_WINDOW_CYCLES, options.timeline_recording?.settle_window_cycles ?? 0);
    // long window cycles (large ingredient LCMs) get fewer warmup window cycles to stay under the tick budget
    const warmup_window_cycles = Math.min(requested_warmup_window_cycles, Math.floor((SIMULATION_BUDGET_TICKS - 1) / duration.ticks));
    const exact_ticks = options.timeline_recording?.settle_ticks;
    if (exact_ticks === undefined && warmup_window_cycles < requested_warmup_window_cycles) {
        logger.log(`Warm-up shortened to ${warmup_window_cycles} window cycles to stay under ${SIMULATION_BUDGET_TICKS} ticks`);
    }
    assert(exact_ticks === undefined || (Number.isInteger(exact_ticks) && exact_ticks >= 0), "The exact timeline start must be a nonnegative whole tick");
    assert(exact_ticks === undefined || exact_ticks <= duration.ticks * Math.floor((SIMULATION_BUDGET_TICKS - 1) / duration.ticks),
        "The exact timeline start exceeds the warm-up tick budget");
    const warmup_window_cycle: Duration = Duration.ofTicks(exact_ticks === undefined ? duration.ticks * warmup_window_cycles
        : exact_ticks);

    logger.log(`Base Cycle Ticks: ${output_cycle_plan.total_duration.ticks}`);
    logger.log(`Warm-up: ${warmup_window_cycle.ticks} ticks`);
    logger.log(`Window cycle time: ${duration.ticks} ticks`);
    return { duration, warmup_window_cycle };
}

/**
 * Step 2: warms the build up, and stops where its state repeats wherever its controls let the key prove a repeat
 * (`warmUpRepeatOf`); in a run of the copies the key holds the lanes they share too. Returns the window cycles its state repeats over, when the warmup reached a repeating state on a
 * build clocked throughout on the run's window cycle; the stability check reads them, and no other repeat.
 */
function warmUp(
    config: Config,
    build: RecordedBuild,
    controlled: ControlledBuild,
    duration: Duration,
    warmup_window_cycle: Duration,
    /** The lanes a run of the copies shares, which the context's states do not hold: keyed with them (`stateKeyWithLanes`) */
    shared_lanes: readonly SharedLane[],
    debug: MutableDebugSettingsProvider,
    debug_steps: DebugSteps,
    logger: Logger,
    shadow?: ShadowWatch,
    /** Told where each whole window cycle of the warm-up ends, beside the shadow's: it only reads (`outputDropsOf`) */
    output_watch?: WindowCycleWatch,
): { repeat_window_cycles: number | undefined; repeat_ticks: number | undefined; ticks_run: number } {
    const { simulation_context } = build;
    const { resettable_registry } = controlled;
    logger.log("Running the warm-up...");
    logger.log("Executing Warmup Step");
    // the clocks start here, on a cold build at its tick 0
    resettable_registry.resetAll(true);
    return withDebugFor(debug, debug_steps, RunnerStepType.WARM_UP, () => {
        const repeat = warmUpRepeatOf(duration.ticks, controlled.installed_controls, warmup_window_cycle.ticks, duration.exact_ticks);
        const controls_key = repeat.armed ? controlsKeyOf(controlled.installed_controls) : undefined;
        const warmup_step = new WarmupStep(simulation_context, warmup_window_cycle,
            repeat.armed
                ? { bin_ticks: repeat.bin_ticks, keyed_from_ticks: repeat.keyed_from_ticks, key: () => `${stateKeyWithLanes(simulation_context, shared_lanes)}\n${controls_key!()}` }
                : undefined, bothWatches(shadow?.warm_up, output_watch));
        warmup_step.execute();
        // a stop left out whole repeats: what the controls count in spans of the run moves on by them
        if (warmup_step.repeat_ticks !== undefined) {
            skipRepeatedTicks(controlled.installed_controls, Math.ceil(warmup_window_cycle.ticks) - warmup_step.ticks_run);
        }
        if (warmup_step.ticks_run < warmup_window_cycle.ticks) {
            logger.log(`Warm-up reached a repeating state after ${warmup_step.ticks_run} ticks`);
        }
        const repeat_ticks = warmup_step.repeat_ticks;
        return {
            repeat_window_cycles: repeat_ticks !== undefined && isPurelyClocked(config, duration.ticks) ? repeat_ticks / duration.ticks : undefined,
            repeat_ticks,
            ticks_run: warmup_step.ticks_run,
        };
    });
}

/**
 * A cold controlled build of a config for a trial that reads nothing but entity states: the staged scaffold's start
 * (nothing in the machines, the loop seeds given once), every inserter and drill on its enable control, and the
 * history observers stripped, since nothing of such a run is recorded. The crafting cycle plan and its LCM come from a
 * run of the same build (rotating clock windows changes neither), so the prepare and planning steps are not run
 * again. The enable controls are reset before the build is handed over; its clock starts at tick 0.
 */
export function coldControlledTrialBuild(
    config: Config,
    output_cycle_plan: OutputCyclePlan,
    recipe_lcm: number,
    options: Pick<RunOptions, "competing_takers_order" | "moving_pickup_phases" | "exact_window_cycle">,
    logger: Logger,
): SimulationContext {
    const build = coldBuildOf(config, options, DebugSettingsProvider.mutable(), logger);
    const controlled = withEnableControls(config, build, output_cycle_plan, recipe_lcm, logger, false, options.exact_window_cycle);
    const context = build.simulation_context;
    detachHistoryObservers(build, context);
    controlled.resettable_registry.resetAll(true);
    return context;
}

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
    /** Bins from `from_bin` to where its state came up again: the run repeats these bins forever */
    cycle_bins: number;
}

/** What the recorded run yields beyond the histories of the build */
interface SimulatedRun {
    /** What was recorded: `simulate_window_cycles` window cycles, or less when `detect_repeat` ended the run at a repeat */
    recorded_duration: Duration;
    /** The repeat that ended the run early, when `detect_repeat` found one */
    state_repeat?: StateRepeat;
    /** The states of the inserters that take the target item out of the build, as it runs */
    output_inserter_states: InserterState[];
    /** What those inserters had dropped before the recorded run */
    dropped_before_run: number;
    fuel_levels: FuelLevelSeries[] | undefined;
    machine_stock: StockRecording | undefined;
    output_dropped_at_first_tick?: number;
    timeline_recording?: TimelineRecording;
}

/**
 * The window cycles that the stability check runs on after the recorded run (`checkOutput`): where the warm-up proved
 * the state repeating over more than one window cycle and that many fit the budget, all of them but the one recorded
 */
function repeatCheckOf(duration: Duration, repeat_window_cycles: number | undefined): Duration | undefined {
    return repeat_window_cycles !== undefined && repeat_window_cycles > 1 && duration.ticks * repeat_window_cycles < SIMULATION_BUDGET_TICKS
        ? Duration.ofTicks(duration.ticks * (repeat_window_cycles - 1))
        : undefined;
}

/**
 * The stop of a run told to ask at ends of its own (`go_on_at`): after each tick, true once `goOn` answers false at the
 * first end the run has reached and not asked at. Each end is where a run made for that many window cycles has run its
 * last tick: its recorded run, as the run's own length is worked out, then the repeat of its stability check
 * (`repeatCheckOf`). Each is a step of its own that runs while its tick is before its end, so each is rounded up on its own.
 */
function goOnStopOf(options: RunOptions, duration: Duration, repeat_window_cycles: number | undefined, first_tick: number, recorded_end: number,
    now: () => number): () => boolean {
    const { window_cycles, goOn } = options.go_on_at!;
    const repeat_check = repeatCheckOf(duration, repeat_window_cycles);
    const simulate_window_cycles = options.simulate_window_cycles ?? 1;
    assert(options.on_context !== undefined, "A run told where to stop is one something is put into (on_context)");
    assert(options.observation_ticks === undefined, "A run told where to stop runs its window cycles, not observation_ticks");
    assert(window_cycles.every((count, at) => Number.isInteger(count) && count > 0 && count < simulate_window_cycles && (at === 0 || count > window_cycles[at - 1])),
        `The counts to stop at (${window_cycles.join(", ")}) must be whole, rising and fewer than the run's ${simulate_window_cycles} window cycles`);
    const ends = window_cycles.map(count => {
        const recorded = Math.ceil(first_tick + Duration.ofTicks(duration.ticks * count).ticks);
        return { count, end: repeat_check === undefined ? recorded : Math.ceil(recorded + repeat_check.ticks) };
    });
    assert(ends.every(it => it.end < recorded_end),
        `The ends to stop at (ticks ${ends.map(it => it.end).join(", ")}, of ${window_cycles.join(", ")} window cycles of ${duration.ticks} ticks, the state `
        + `repeating every ${repeat_window_cycles ?? "(none proved)"}) must come before the run's recorded end at tick ${recorded_end}`);
    let next = 0;
    return () => {
        if (next >= ends.length || now() < ends[next].end) return false;
        return !goOn(ends[next++].count);
    };
}

/** Step 3: runs the build for the window cycles asked for, with its transfers and states recorded */
function simulate(
    build: RecordedBuild,
    controlled: ControlledBuild,
    all_output_inserters: InserterState[],
    duration: Duration,
    options: RunOptions,
    debug: MutableDebugSettingsProvider,
    debug_steps: DebugSteps,
    logger: Logger,
    /** Bin at whose boundaries a repeated state repeats forever; the run stops early at a repeat (see detect_repeat) */
    repeat_bin: { ticks: number; window_cycles: number } | null = null,
    /** The shadow of the warm-up, told what the recorded run's first window cycle gave */
    shadow?: ShadowWatch,
    /** The window cycles over which the warm-up proved the state repeating, which the stability check runs on (`go_on_at`) */
    repeat_window_cycles?: number,
): SimulatedRun {
    const { simulation_context, inventory_transfer_history, state_transition_history } = build;
    const { resettable_registry } = controlled;
    logger.log(`Starting simulation for ${duration.ticks} ticks`);
    logger.log("Executing Simulate Step");
    inventory_transfer_history.clear();
    state_transition_history.clear();
    // a run whose caller reads no histories records none (the run's histories are then empty)
    inventory_transfer_history.recording = options.record_histories !== false;
    state_transition_history.recording = options.record_histories !== false;
    const ticks_before_run = simulation_context.tick_provider.getCurrentTick() - build.relative_tick.start;
    inventory_transfer_history.ticks_before_run = ticks_before_run;
    build.relative_tick.start = simulation_context.tick_provider.getCurrentTick();
    // with no warm-up the clocks start with the recorded run; after one they have run since the warm-up started them: the
    // planning schedules start again for the recorded run, and so do the clocks of the game, unless they run through it
    // (`withEnableControls`)
    resettable_registry.resetAll(ticks_before_run === 0);

    const simulate_window_cycles = options.simulate_window_cycles ?? 1;
    const recorded_duration = Duration.ofTicks(options.observation_ticks ?? duration.ticks * simulate_window_cycles);
    const fuel_level_recorder = options.fuel_levels
        ? new FuelLevelRecorder(simulation_context.machines.map(it => it.machine_state))
        : undefined;
    // What the output inserters drop in the recorded run is counted as they drop it. Their transfers are no measure
    // of it: a hand is recorded when the inserter is back, so one dropped in the last ticks of the run is missing.
    const output_inserter_states = simulation_context.inserters
        .map(it => it.inserter_state)
        .filter(state => all_output_inserters.some(os => os.inserter.entity_id.id === state.entity_id.id));
    const dropped_before_run = output_inserter_states.reduce((sum, state) => sum + state.items_dropped, 0);
    // a run that is watched for a repeat may end long before the window cycles it was asked for, so it grows its series
    const may_end_early = repeat_bin !== null && repeat_bin.ticks < recorded_duration.ticks;
    const stock_recorder = options.machine_stock
        ? new StockRecorder(simulation_context.machines.map(it => it.machine_state), simulation_context.inserters.map(it => ({
            state: it.inserter_state, sink: it.sink_state,
            drop_room: it.hand.drop.roomForStack === undefined ? undefined : () => it.hand.drop.roomForStack!(),
            // the update list, made with the run's first World: asked only once it is
            listing: () => simulation_context.inserterScheduling().listingOf(it),
        })),
            may_end_early ? undefined : recorded_duration.ticks, options.stock_detail)
        : undefined;
    const timeline_recorder = options.timeline_recording
        ? new TimelineRecorder(simulation_context, options.timeline_recording)
        : undefined;
    let state_repeat: StateRepeat | undefined;
    let repeat_stop: (() => boolean) | undefined;
    if (repeat_bin !== null && repeat_bin.ticks < recorded_duration.ticks) {
        const boundary_by_key = new Map<string, number>();
        const first_tick = simulation_context.tick_provider.getCurrentTick();
        boundary_by_key.set(simulationStateKey(simulation_context), 0);
        repeat_stop = () => {
            const ticks = simulation_context.tick_provider.getCurrentTick() - first_tick;
            if (ticks % repeat_bin.ticks !== 0) {
                return false;
            }
            const boundary = ticks / repeat_bin.ticks;
            const key = simulationStateKey(simulation_context);
            const earlier = boundary_by_key.get(key);
            if (earlier !== undefined) {
                state_repeat = { bin_ticks: repeat_bin.ticks, window_cycles_per_bin: repeat_bin.window_cycles, from_bin: earlier, cycle_bins: boundary - earlier };
                return true;
            }
            boundary_by_key.set(key, boundary);
            return false;
        };
    }
    // the after-tick phase's recorders, in this order
    const first_tick_of_run = simulation_context.tick_provider.getCurrentTick();
    const go_on_stop = options.go_on_at === undefined ? undefined
        : goOnStopOf(options, duration, repeat_window_cycles, first_tick_of_run, first_tick_of_run + recorded_duration.ticks,
            () => simulation_context.tick_provider.getCurrentTick());
    const repeat = repeat_stop;
    const stop_early = repeat === undefined ? go_on_stop : go_on_stop === undefined ? repeat : () => repeat() || go_on_stop();
    const judged_recorder = shadow?.judged(() => simulation_context.tick_provider.getCurrentTick() - first_tick_of_run);
    // The held series starts after this tick, so only the physical drop counter can account for its full delivery.
    let output_dropped_at_first_tick: number | undefined;
    const first_drop_recorder: TickRecorder | undefined = stock_recorder === undefined ? undefined : {
        record() {
            output_dropped_at_first_tick ??= output_inserter_states.reduce((sum, state) => sum + state.items_dropped, 0) - dropped_before_run;
        },
    };
    const recorders: TickRecorder[] = [fuel_level_recorder, stock_recorder, timeline_recorder, judged_recorder, first_drop_recorder]
        .filter(recorder => recorder !== undefined);
    const simulate_step = new SimulateStep(simulation_context, recorded_duration, recorders, stop_early);
    withDebugFor(debug, debug_steps, RunnerStepType.SIMULATE, () => simulate_step.execute());
    // the drills still enabled where the run ends have their last run recorded
    for (const observer of build.history_observers) {
        if (observer instanceof DrillTransferTracker) observer.endRun();
    }

    const actual_duration = simulate_step.ticks_run < recorded_duration.ticks ? Duration.ofTicks(simulate_step.ticks_run) : recorded_duration;
    if (state_repeat !== undefined) {
        logger.log(`Simulation repeats: the state at bin ${state_repeat.from_bin + state_repeat.cycle_bins} equals bin ${state_repeat.from_bin} (${state_repeat.bin_ticks} ticks a bin), so the run repeats those ${state_repeat.cycle_bins} bins forever`);
    }
    logger.log(`Simulation complete`);

    return {
        recorded_duration: actual_duration,
        state_repeat,
        output_inserter_states,
        dropped_before_run,
        fuel_levels: fuel_level_recorder?.series(),
        machine_stock: stock_recorder?.recording(),
        output_dropped_at_first_tick,
        timeline_recording: timeline_recorder?.recording("clock", actual_duration.ticks,
            inventory_transfer_history.ticks_before_run, simulation_context.target_production_rate.copies),
    };
}

/** The transfers of the recorded run, as the windows of the plan are read off them */
function finalHistoryOf(
    build: RecordedBuild,
    output_cycle_plan: OutputCyclePlan,
    all_output_inserters: InserterState[],
    duration: Duration,
    logger: Logger,
): InventoryTransferHistory {
    const { simulation_context, inventory_transfer_history } = build;
    // Process transfer history
    const merged_ranges = InventoryTransferHistory.mergeOverlappingRanges(inventory_transfer_history);
    const offset_history = InventoryTransferHistory.correctNegativeOffsets(merged_ranges);
    const trimmed_history = InventoryTransferHistory.trimEndsToAvoidBackSwingWakeLists(
        offset_history,
        simulation_context.entity_registry,
        output_cycle_plan.entity_transfer_map,
        duration.ticks,
    );
    const final_history = windowsOfThePlanWhereInsertersRunFree(
        clipBeltFillerWindows(
            trimmed_history,
            simulation_context.entity_registry,
            new Set(all_output_inserters.map(os => os.inserter.entity_id.id)),
        ),
        simulation_context.entity_registry,
        output_cycle_plan,
        duration.ticks,
    );

    logger.log("\n--- Transfer History ---");
    InventoryTransferHistory.print(final_history, logger);
    return final_history;
}

/** The same planned count used in a result and in a pre-simulation window cycle refusal, including final container takers. */
function plannedOutputSwingCount(output_cycle_plan: OutputCyclePlan, output_inserters: readonly InserterState[],
    output_inserter_ids: ReadonlySet<string>): number {
    const swing_counts = output_cycle_plan.entity_transfer_map;
    // The output swings of one output machine a cycle, over all the inserters that take from it; for a target that counts
    // an item destroyed, the hands brought into one machine that destroys it, over all the inserters that bring them
    const destroyed = output_cycle_plan.production_rate.counts === "destroyed";
    const endOf = (inserter: Inserter) => destroyed ? inserter.sink.entity_id.id : inserter.source.entity_id.id;
    const first_output_machine_id = endOf(output_inserters[0].inserter);
    let swings_of_first_output_machine = 0;
    for (const [entity_id, etc] of swing_counts.entries()) {
        if (output_inserter_ids.has(entity_id.id) && Entity.isInserter(etc.entity) && endOf(etc.entity) === first_output_machine_id) {
            swings_of_first_output_machine += etc.total_transfer_count.toDecimal();
        }
    }
    return Math.max(1, Math.round(swings_of_first_output_machine));

}

/** What the recorded run made, against what the plan expects */
interface OutputCheck {
    output_inserter_ids: Set<string>;
    stability_check: SimulationStabilityCheck;
    total_expected_output: number;
    used_terminal_swing_count: number;
}

/**
 * Counts what the recorded run made against what the plan expects, the lanes it exports against what their consumers
 * take, and, when the warmup found the state repeating over several window cycles, the output over all of them.
 */
function checkOutput(
    build: RecordedBuild,
    planned_cycle: PlannedOutputCycle,
    recipe_lcm: number,
    duration: Duration,
    simulated: SimulatedRun,
    final_history: InventoryTransferHistory,
    repeat_window_cycles: number | undefined,
    logger: Logger,
): OutputCheck {
    const { simulation_context, inventory_transfer_history, state_transition_history } = build;
    const { output_inserters, all_output_inserters, output_cycle_plan } = planned_cycle;
    const { output_inserter_states, dropped_before_run } = simulated;
    const swing_counts = output_cycle_plan.entity_transfer_map;

    // Compute output stability: compare actual items transferred by output inserters
    // against the expected amount derived from the crafting cycle plan.
    const output_inserter_ids = new Set(all_output_inserters.map(os => os.inserter.entity_id.id));
    const total_actual_output = output_inserter_states.reduce((sum, state) => sum + state.items_dropped, 0) - dropped_before_run;
    const total_expected_output_float = expectedOutputOf(swing_counts, output_inserter_ids, recipe_lcm);
    const total_expected_output = Math.round(total_expected_output_float);
    const used_terminal_swing_count = plannedOutputSwingCount(output_cycle_plan, output_inserters, output_inserter_ids);

    const export_shortfalls = exportedLanesShortOfConsumption(simulation_context.entity_registry, final_history, output_inserter_ids, duration.ticks);
    for (const lane of export_shortfalls) {
        logger.log(`Stability check: belt ${lane.belt_id} ${lane.item} exported ${Number(lane.delivered_per_second.toFixed(2))} a second, consumers take ${lane.expected_per_second}`);
    }

    const full_output_chests = fullOutputChestsOf(simulation_context, output_inserter_states);

    // the simulated window cycle can hit the expected output while the window cycles it alternates with fall short
    let repeat_output_items: number | undefined;
    const repeat_check = repeatCheckOf(duration, repeat_window_cycles);
    if (repeat_check !== undefined) {
        state_transition_history.recording = false;
        new SimulateStep(simulation_context, repeat_check).execute();
        repeat_output_items = 0;
        for (const [entity_id, transfers] of inventory_transfer_history.entries()) {
            if (output_inserter_ids.has(entity_id.id)) {
                repeat_output_items += transfers.reduce((s, t) => s + t.amount, 0);
            }
        }
        logger.log(`Stability check: state repeats every ${repeat_window_cycles} window cycles, output over them=${repeat_output_items}`);
    }
    const repeats_at_expected_output = repeat_window_cycles === undefined || repeat_output_items === undefined
        || Math.abs(repeat_output_items - total_expected_output_float * repeat_window_cycles) <= LCM_STABILITY_TOLERANCE * repeat_window_cycles;

    const stability_check: SimulationStabilityCheck = {
        holds: Math.abs(total_actual_output - total_expected_output) <= LCM_STABILITY_TOLERANCE && export_shortfalls.length === 0
            && repeats_at_expected_output,
        actual_output_items: total_actual_output,
        expected_output_items: total_expected_output,
        used_lcm: recipe_lcm,
        repeat_window_cycles,
        repeat_output_items,
        ...(full_output_chests.length > 0 && { full_output_chests }),
        ...(export_shortfalls.length > 0 && { export_shortfalls }),
    };
    logger.log(`Stability check: actual=${total_actual_output} expected=${total_expected_output} stable=${stability_check.holds} (tolerance=${LCM_STABILITY_TOLERANCE})`);

    return { output_inserter_ids, stability_check, total_expected_output, used_terminal_swing_count };
}

/** What the output inserters are planned to move in a window cycle of the plan, unrounded */
function expectedOutputOf(swing_counts: EntityTransferCountMap, output_inserter_ids: ReadonlySet<string>, recipe_lcm: number): number {
    let expected = 0;
    for (const [entity_id, etc] of swing_counts.entries()) {
        if (output_inserter_ids.has(entity_id.id)) {
            expected += etc.total_transfer_count.toDecimal() * etc.stack_size * recipe_lcm;
        }
    }
    return expected;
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

/** What the output inserters of a run had dropped at the start of each window cycle of its warm-up, and its watch */
interface OutputDrops {
    /** Told where each window cycle of the warm-up ends; undefined where the window cycle is not a whole number of ticks */
    watch: WindowCycleWatch | undefined;
    /** What the output inserters had dropped at the warm-up's start and at the end of each of its window cycles, in order */
    at_cycle_starts: number[];
    /** What they have dropped so far */
    dropped(): number;
}

/**
 * A reader of what a run's output inserters drop, kept at the start of each window cycle of its warm-up (`OutputDrops`):
 * made just before the warm-up starts, which it reads as the first window cycle's start. It changes nothing in the run.
 */
function outputDropsOf(build: RecordedBuild, all_output_inserters: InserterState[], duration: Duration): OutputDrops {
    const ids = new Set(all_output_inserters.map(it => it.inserter.entity_id.id));
    const states = build.simulation_context.inserters.map(it => it.inserter_state).filter(state => ids.has(state.entity_id.id));
    const dropped = () => states.reduce((sum, state) => sum + state.items_dropped, 0);
    const at_cycle_starts = [dropped()];
    const watch = Number.isInteger(duration.ticks)
        ? { window_cycle_ticks: duration.ticks, cycle_ended: () => { at_cycle_starts.push(dropped()); } }
        : undefined;
    return { watch, at_cycle_starts, dropped };
}

/** Both watches of a warm-up's window cycles, where both are given; they count the same window cycle */
function bothWatches(first: WindowCycleWatch | undefined, second: WindowCycleWatch | undefined): WindowCycleWatch | undefined {
    if (first === undefined || second === undefined) return first ?? second;
    assert(first.window_cycle_ticks === second.window_cycle_ticks, `Two watches of a warm-up count window cycles of ${first.window_cycle_ticks} and ${second.window_cycle_ticks} ticks`);
    return { window_cycle_ticks: first.window_cycle_ticks, cycle_ended: () => { first.cycle_ended(); second.cycle_ended(); } };
}

/**
 * Whether a planning run with its late output hands filled (`fill_late_output_hands`) moves its output over the repeat its
 * warm-up proved, not over its one recorded window cycle alone: where the state repeats every p window cycles, what its
 * output inserters dropped over the p window cycles that end with the recorded one (the p - 1 last of the warm-up and the
 * recorded one) is counted against the expected output times p. Over a proven repeat any p window cycles from its start
 * move the same, and the run is not taken past its recorded window cycle. It does not hold where the warm-up proved no
 * repeat, where the repeat or the warm-up is not a whole number of window cycles, or where the repeat would run past the
 * tick budget.
 */
function lateOutputHandsCheckOf(
    planned_cycle: PlannedOutputCycle,
    recipe_lcm: number,
    duration: Duration,
    output: OutputCheck,
    output_drops: OutputDrops,
    /** What the output inserters had dropped when the recorded window cycle ended */
    dropped_at_recorded_end: number,
    warmup: { repeat_ticks: number | undefined; ticks_run: number },
    logger: Logger,
): LateOutputHandsCheck {
    const window_cycles = warmup.repeat_ticks === undefined ? undefined : warmup.repeat_ticks / duration.ticks;
    const warm_up_window_cycles = warmup.ticks_run / duration.ticks;
    // the start of the first of the p window cycles, among the warm-up's window-cycle starts
    const first = window_cycles === undefined ? -1 : warm_up_window_cycles - (window_cycles - 1);
    if (window_cycles === undefined || !Number.isInteger(window_cycles) || !Number.isInteger(warm_up_window_cycles)
        || duration.ticks * window_cycles >= SIMULATION_BUDGET_TICKS || first < 0 || first >= output_drops.at_cycle_starts.length) {
        logger.log(`Planning run with the late output hands filled: no repeat counted (repeat ${warmup.repeat_ticks ?? "none"} ticks, warm-up ${warmup.ticks_run} ticks)`);
        return { repeat_window_cycles: window_cycles, output_items: undefined, expected_items: undefined, holds: false };
    }
    const expected_items = expectedOutputOf(planned_cycle.output_cycle_plan.entity_transfer_map, output.output_inserter_ids, recipe_lcm) * window_cycles;
    const output_items = dropped_at_recorded_end - output_drops.at_cycle_starts[first];
    const holds = Math.abs(output_items - expected_items) <= LCM_STABILITY_TOLERANCE * window_cycles;
    logger.log(`Planning run with the late output hands filled: state repeats every ${window_cycles} window cycles, output over the ${window_cycles} ending with the recorded one=${output_items} expected=${expected_items} holds=${holds}`);
    return { repeat_window_cycles: window_cycles, output_items, expected_items, holds };
}

/**
 * With the disturbance_trial option: the trials of the loss, from where the recorded run ended (see
 * disturbance-trial.ts). Nothing of them goes into the run's histories.
 */
function disturbanceTrialOf(
    config: Config,
    build: RecordedBuild,
    controlled: ControlledBuild,
    simulated: SimulatedRun,
    options: RunOptions,
    logger: Logger,
    /** Where every terminal output drops into a sink that never blocks, its branches: judged by their rate (terminal-rate.ts) */
    terminal_branches: readonly TerminalBranch[],
): LossOutcome | undefined {
    if (!options.disturbance_trial) {
        return undefined;
    }
    // the run above is over: the trials go on from where it ended, and nothing of them goes into its histories
    build.inventory_transfer_history.recording = false;
    build.state_transition_history.recording = false;
    // so the observers that feed them have nothing to do: a trial ticks a few hundred thousand times
    const trial_context = build.simulation_context;
    detachHistoryObservers(build, trial_context);
    const loss_window_cycle = options.disturbance_trial.window_cycle_ticks;
    const repeat = subtickClockForWindowCycle(loss_window_cycle, options.exact_window_cycle);
    const bin = Number.isInteger(loss_window_cycle) ? { ticks: loss_window_cycle, window_cycles: 1 }
        : repeat === null ? null : { ticks: repeat.window_cycle_ticks, window_cycles: repeat.scale };
    assert(bin !== null, `A clock of ${Number(loss_window_cycle.toFixed(3))} ticks does not repeat in whole ticks, so its output cannot be counted by the window cycle`);
    const own_clock_ticks = Array.from(controlled.inserter_clocks.values()).filter(clock => clock.own_clock).map(clock => clock.modulus);
    // boundaries a whole proven bin apart repeat for good; in bins of the window cycle that is every `stride`-th boundary
    const proven_bin = provenRepeatBin(config, loss_window_cycle, options.exact_window_cycle);
    const proof_stride = proven_bin !== null && Number.isInteger(proven_bin.ticks / bin.ticks) ? proven_bin.ticks / bin.ticks : null;
    // the belts with a consumption rate have to keep receiving it, as the output keeps coming
    const inserter_states = new Map(trial_context.inserters.map(it => [it.inserter_state.entity_id.id, it.inserter_state] as const));
    const watched_exports = exportedItemsOf(trial_context.entity_registry, new Set(simulated.output_inserter_states.map(state => state.entity_id.id)))
        .map(exported => ({ exported, fillers: exported.filler_ids.flatMap(id => inserter_states.get(id) ?? []) }));
    // where the clock counts 1: a repeat that is not at the rate in its bins is counted again on the clock
    const clock_counts_one_at = clockCountsOneAt(controlled.resettable_registry.clocks(), loss_window_cycle, bin.ticks, trial_context.tick_provider.getCurrentTick());
    // the build has stopped once a window cycle of the clock (in whole ticks: every window opens in it) has gone by with nothing
    // done, not a bin: a subtick clock's bin is many window cycles
    const disturbance_trial = runLossTrials(trial_context, simulated.output_inserter_states, options.disturbance_trial, bin,
        Math.max(Math.ceil(loss_window_cycle), ...own_clock_ticks), proof_stride, watched_exports, terminal_branches, clock_counts_one_at);
    logger.log(`Loss trial (${options.disturbance_trial.loss.kind}): back_to_rate=${disturbance_trial.recovers} over ${disturbance_trial.trials.length} trials`);
    return disturbance_trial;
}

/**
 * What a trial of a clock yields: the clock-only run of a build, as its blueprint runs it, with what it moved and
 * what was recorded of it. It plans nothing of its own and exports nothing.
 */
export interface TrialRun {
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
}

/** The facts of every machine of a context, in its order: each machine's traits are built once, from the configuration it keeps, and projected */
function machineFactsOfContext(simulation_context: SimulationContext): MachineFactsEntry[] {
    return simulation_context.machines.map(it => ({
        entity_id: it.machine_state.machine.entity_id.id,
        facts: machineFactsOfEntity(it.machine_state.machine),
    }));
}

export function trialRunOf(run: BuildRun): TrialRun {
    return {
        ...(run.clock_tick_at_start !== undefined && { clock_tick_at_start: run.clock_tick_at_start }),
        timeline_recording: run.timeline_recording,
        state_repeat: run.state_repeat,
        stability_check: run.stability_check,
        simulation_duration: run.duration,
        transfer_history: run.final_history,
        // a run made without its final history (the run backend's core mode, for a caller that reads none: core-result.ts
        // `isUnreadValue`) passes on the member it has, which throws where it is read
        serializable_transfer_history: isUnreadValue(run.final_history) ? run.final_history as never
            : serializeTransferHistory(run.final_history, run.simulation_context.entity_registry, run.recorded_duration.ticks),
        serializable_state_transition_history: run.state_transition_history,
        machine_facts: machineFactsOfContext(run.simulation_context),
        fuel_levels: run.fuel_levels,
        machine_stock: run.machine_stock,
        disturbance_trial: run.disturbance_trial,
    };
}

/** The options of GenerateClockOptions the planning run itself reads, and where its led pickups count from (see `RunOptions`) */
type UnclockedRunOptions = Pick<GenerateClockOptions, "debug" | "debug_steps" | "logger" | "factorio_states" | "fractional_swings"> & { pickup_start?: PickupStart };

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
    item_names: Map<string, string>;
    /** The EntityId of every entity, the history's own where it has one: the blueprint looks up swing counts by EntityId identity */
    entity_ids: Map<string, EntityId>;
}

/**
 * Plans a clock for a configuration: the build is run with each inserter waiting on its machine's inventory (see
 * `runBuild`), and each inserter's windows are the ticks it moved items. Nothing is checked and nothing is exported
 * here: the clock of the plan is `clockOfPlan`, its check and export `checkedClock`.
 */
export function unclockedRun(config: Config, options: UnclockedRunOptions = {}): UnclockedRun {
    const logger = options.logger ?? defaultLogger;
    const asked: RunOptions = { logger, debug: options.debug, debug_steps: options.debug_steps, factorio_states: options.factorio_states,
        ...(options.fractional_swings === true && { fractional_swings: true }),
        ...(options.pickup_start !== undefined && { pickup_start: options.pickup_start }) };
    const run = withTickPurpose("planning", () => withLateOutputHandsFilled(config, asked, runBuild(config, asked), logger));
    // Throws LaneCapacityError if one unit asks a belt lane for more than it carries; after the run, so the planner's
    // own refusal of the target comes first
    assertLaneCapacity(config);
    const { simulation_context, final_history, always_enabled_by_config } = run;
    const unslacked_windows = windowsFromHistory(final_history, simulation_context.entity_registry, always_enabled_by_config);
    const entity_ids = new Map(simulation_context.entity_registry.getAll().map(entity => [entity.entity_id.id, entity.entity_id]));
    for (const entity_id of final_history.getAllTransfers().keys()) {
        // the blueprint looks up swing counts by EntityId identity, so prefer the history's own keys
        entity_ids.set(entity_id.id, entity_id);
    }
    // item names keep inserters outside the plan with identical windows from being deduplicated into one combinator
    const item_names = new Map(Array.from(final_history.entries(), ([entity_id, transfers]) =>
        [entity_id.id, Array.from(new Set(transfers.map(t => t.item_name))).sort().join(",")] as const
    ));
    // an inserter with a clock of its own takes the items it carries from the inserter: its transfers are not always in
    // the history, and its own name would keep inserters with the same windows from being merged into one combinator
    for (const inserter of [
        ...fuelOnlyInserters(simulation_context.entity_registry),
        ...byProductOnlyInserters(simulation_context.entity_registry),
    ]) {
        item_names.set(inserter.entity_id.id, Array.from(inserter.filtered_items).sort().join(","));
    }
    return { config, logger, run, unslacked_windows, item_names, entity_ids };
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
export function clockOfPlan(plan: UnclockedRun, options: Pick<GenerateClockOptions, "lane_hand_room" | "fuel_hand_room"> = {}): PlannedClock {
    return clockOfWindows(plan, plan.unslacked_windows, options);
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
    const { run: { simulation_context: { entity_registry }, final_history }, unslacked_windows } = plan;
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
): PlannedClock {
    const { config, logger, run: { simulation_context, duration, total_expected_output } } = plan;
    const window_cycle = duration.exact_ticks ?? duration.ticks;
    const full_lane_hand_room = laneHandRoomTicks(simulation_context.entity_registry);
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
        ? new Map(Array.from(fuelRoomTicks(simulation_context.entity_registry))
            .filter(([key]) => (unslacked_windows.get(key)?.length ?? 0) > 0))
        : new Map<string, number>();
    // where a lane has backpressure every window of an inserter that takes from it lasts as long as a hand takes from the
    // lanes at rest at the belt's speed, and the room for one more hand is added after that.
    const backpressure_hand_ticks = backpressureHandTicks(simulation_context.entity_registry);
    const base_windows = withWindowsAtLeast(withWindowsLengthened(unslacked_windows, fuel_hand_room, window_cycle), backpressure_hand_ticks, window_cycle);
    const trial = mode === "trial"
        ? laneHandRoomTrial(config, base_windows, full_lane_hand_room, duration.ticks, total_expected_output, logger,
            fractionalSwingsOf(plan.run.output_cycle_plan, plan.run.duration.exact_ticks))
        : null;
    const use_lane_hand_room = mode === "always" || (trial !== null && trial.helps);
    const added = use_lane_hand_room ? full_lane_hand_room : new Map<string, number>();
    const belt = clockBeltOf(config, simulation_context.entity_registry, unslacked_windows);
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
    const { logger, run: { output_cycle_plan, simulation_context, duration, recipe_lcm } } = plan;
    const margins = randomAmountMargins(output_cycle_plan, simulation_context.entity_registry, windows, duration.ticks, recipe_lcm);
    if (margins.margins.length === 0 && margins.crafting.length === 0) {
        return { windows };
    }
    const added = margins.margins.filter(it => it.added_hands > 0);
    for (const margin of added) {
        logger.log(`Machine ${margin.machine_id}: the enable windows of ${margin.inserter_ids.join(", ")} get ${margin.added_hands} hand(s) `
            + `of room each for ${margin.item}: ${margin.room_items} over the ${margin.expected_items} a window cycle brings on average, `
            + `against ${margin.needed_items.toFixed(1)} needed`);
    }
    return { windows: added.length === 0 ? windows : margins.windows, random_margins: { windows: margins.margins, crafting: margins.crafting } };
}

/** What a clock's export carries beyond the plan and its windows */
interface ClockExportExtras {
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
    item_names?: ReadonlyMap<string, string>;
    /** In place of the clock's: observed windows are what the inserters did, fuel hands included, so they have none */
    fuel_hand_room_ticks?: Record<string, number>;
    /** The inserters the strategy that made the windows left without one, with its reason */
    left_open?: ReadonlyMap<string, AlwaysOnReason>;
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
        simulation_context, target_production_rate, output_cycle_plan, recipe_lcm, computed_lcm, serializable_transfer_plan,
        duration, recorded_duration, final_history, state_transition_history, stability_check, used_terminal_swing_count,
    } = plan.run;
    // the windows of the drills into chests, from their takers' as the clock-only check made them (see runAsBuiltCheck)
    const chest_drill_clock = chestDrillWindows(plan.config, windows, duration.ticks);
    windows = chest_drill_clock.windows;
    for (const drill of chest_drill_clock.drills) {
        plan.logger.log(chestDrillClockLine(drill));
    }
    const item_names = new Map(plan.item_names);
    for (const [key, name] of extras.item_names ?? []) {
        item_names.set(key, name);
    }
    const subtick_clock = subtickClockForWindowCycle(duration.ticks, duration.exact_ticks);

    // before the blueprint, which exports the fuel clocks this settles on
    const { inserter_clocks, fuel_plan, fuel_consumption_view } = settledFuelClocks(plan, windows, options);

    const clock_windows = withInserterClocks(windows, inserter_clocks, duration.ticks);
    // phase 1 of the router: the route of every inserter and drill, whose Lefts are the clock's reasons (enable-control-router.ts)
    const always_on_reasons = alwaysOnReasonsOf(classifyEntities(simulation_context.entity_registry, {
        has_windows: id => clock_windows.has(id),
        inserter_clock: id => inserter_clocks.get(id),
        chest_drills: chest_drill_clock.drills,
        clocked_by_config: clockedByConfig(plan.config),
        override: plan.run.always_enabled_by_config,
        left_open: extras.left_open ?? new Map(),
        swung: new Set(Array.from(final_history.entries()).filter(([, transfers]) => transfers.length > 0).map(([entity_id]) => entity_id.id)),
    }));

    const blueprintForWindows = (all_windows: Map<string, OpenRange[]>, subtick_clock?: SubtickClock, use_modulo = false): SignalPerInserterBlueprint => {
        const clocked = withInserterClocks(all_windows, inserter_clocks, duration.ticks);
        return createSignalPerInserterBlueprint(
            target_production_rate.machine_production_rate.item,
            output_cycle_plan,
            duration,
            recipe_lcm,
            InventoryTransferHistory.removeDuplicateEntities(new InventoryTransferHistory(new Map(
                Array.from(clocked.entries()).map(([key, ranges]) => [
                    entity_ids.get(key)!,
                    // the entities of the plan share a combinator whatever they carry; one outside it, by the items it carries
                    ranges.map(tick_range => ({ item_name: inserter_clocks.has(key) ? item_names.get(key) ?? key : "", tick_range, amount: 0 })),
                ])
            ))),
            simulation_context.entity_registry,
            subtick_clock,
            use_modulo,
            inserter_clocks,
            clock.turns,
        );
    };
    const moduloBlueprintFor = (all_windows: Map<string, OpenRange[]>) => {
        if (options.modulo_blueprint === false) {
            return undefined;
        }
        const exported = blueprintForWindows(all_windows, undefined, true);
        // only worth offering when a window repeats within the window cycle: a fuel clock alone is a modulo of the clock too
        return exported.modulo ? exported : undefined;
    };
    const subtickClockFor = (all_windows: Map<string, OpenRange[]>) => {
        if (!subtick_clock) {
            return undefined;
        }
        const { blueprint, schedule } = blueprintForWindows(all_windows, subtick_clock);
        return { clock: subtick_clock, blueprint, schedule };
    };

    const { blueprint, schedule } = blueprintForWindows(windows);
    const modulo = moduloBlueprintFor(windows);
    const histories: Pick<TrialRun, "simulation_duration" | "transfer_history" | "serializable_transfer_history" | "serializable_state_transition_history" | "machine_facts"> =
        extras.histories ?? {
            simulation_duration: duration,
            transfer_history: final_history,
            serializable_transfer_history: serializeTransferHistory(final_history, simulation_context.entity_registry, recorded_duration.ticks),
            serializable_state_transition_history: state_transition_history,
            machine_facts: machineFactsOfContext(simulation_context),
        };
    return {
        ...histories,
        blueprint,
        schedule,
        modulo_blueprint: modulo?.blueprint,
        modulo_schedule: modulo?.schedule,
        subtick: subtickClockFor(windows),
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
    const { simulation_context, crafting_shares, always_enabled_by_config, duration, inserter_clocks } = plan.run;
    const fuel_plan = fuelPlan(simulation_context.entity_registry, inserter_clocks, crafting_shares, duration.ticks);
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
        measured_clocks = unplannedInserterClocks(simulation_context.entity_registry, duration.ticks, crafting_shares, measured_intervals, always_enabled_by_config);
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
            fuel_plan: fuelPlan(simulation_context.entity_registry, inserter_clocks, crafting_shares, duration.ticks, limit_lasted),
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
        fuel_plan: fuelPlan(simulation_context.entity_registry, measured_clocks, crafting_shares, duration.ticks,
            new Map(measured_view.fuel_levels.flatMap(levels => levels.limit_lasts_ticks === null
                ? [] : [[levels.machine_id, levels.limit_lasts_ticks] as const]))),
        fuel_consumption_view: measured_view,
    };
}

/** The clock-only run of a trial, as the result carries it */
export function clockOnlyRunOf(run: TrialRun): ClockOnlyRun {
    const observation_span = run.stability_check.observation_span;
    return {
        ...(observation_span !== undefined && { observation_span }),
        transfer_history: run.serializable_transfer_history,
        state_transition_history: run.serializable_state_transition_history,
    };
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
type ClockCheckExtras = Pick<ClockExportExtras, "search" | "left_open"> & {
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
    let item_names: ReadonlyMap<string, string> | undefined;
    if (options.verify_as_built ?? false) {
        const report = (n: number, total: number) => options.on_progress_detail?.(`Checking clock-only output, clock start ${n}/${total}`);
        // a confirmed search pick ran the same unshifted run, pickup phase starts and long run on these windows
        const passed = extras.verified !== undefined && extras.verified.windows === windows
            ? { run: extras.verified.run, long_run_ticks: FREE_RUNNING_CHECK_TICKS } : undefined;
        const input = [config, windows, window_cycle, logger, AS_BUILT_START_PHASES, report, long_run_ticks,
            passed, false, "loop-windows", swings] as const;
        // the identical check may have run for the room's trial on exactly these windows (see clockOfPlan)
        const as_built_run = clock.as_built_run !== null && windows === clock.windows ? clock.as_built_run
            : discard_after_long_run === undefined ? runAsBuiltCheck(...input, extras.through ?? "starts")
                : runAsBuiltCheck(...input, discard_after_long_run);
        if (as_built_run === null) {
            // A discarded retry can still fail to export. Give the caller that error without publishing a partial check.
            exportClock(plan, clock, windows, options);
            return null;
        }
        let kept_run = as_built_run;
        // also where the clock does not hold without them: the windows of a loop can make it hold
        if (options.loop_windows !== false) {
            const looped = trialWithLoopWindows(config, windows, window_cycle, as_built_run, AS_BUILT_START_PHASES, logger, options.on_progress_detail,
                false, options.loop_windows !== "out-of-loop", swings);
            if (looped !== null) {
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
    return exportClock(plan, clock, windows, options, { clock_only_run, loop_windows, item_names, search: extras.search, left_open: extras.left_open });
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

/** The crafting cycle of a build, with the machines that make the target item and the inserters that take it out */
interface PlannedOutputCycle {
    target_production_rate: TargetProductionRate;
    output_machine_state_machines: CraftingMachineArchetype[];
    /** One output inserter per output machine, which the swings of a cycle are counted by */
    output_inserters: InserterState[];
    /** Every inserter that takes the target item out of the build */
    all_output_inserters: InserterState[];
    output_cycle_plan: OutputCyclePlan;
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

/** What each machine of a context's build crafted so far, by machine id (`PreparedCrafts`) */
export function craftsOfContext(simulation_context: SimulationContext): PreparedCrafts {
    return new Map(simulation_context.machines.map(({ machine_state }) => [machine_state.entity_id.id, machine_state.craftCount]));
}

/**
 * The crafting cycle the clock is planned around, for a build whose machines have been run until output blocked
 * (the prepare step): what was crafted by then sets how many hands the output inserters take per cycle.
 * Throws when the build cannot reach the target rate or an output machine has no inserter taking from it.
 */
export function planOutputCycle(config: Config, simulation_context: SimulationContext, logger: Logger, fractional_swings: boolean = false): PlannedOutputCycle {
    const planned = plannedOutputCycleOf(config, simulation_context.entity_registry, craftsOfContext(simulation_context), logger, fractional_swings);
    // the context's states of the planned entities, by id (the states are the registry's entities in its order)
    const inserter_states = simulation_context.state_registry.getAllStates().filter(EntityState.isInserter);
    const stateOf = (inserter: Inserter): InserterState => {
        const state = inserter_states.find(it => it.entity_id.id === inserter.entity_id.id);
        assert(state !== undefined, `No state of ${inserter.entity_id}`);
        return state;
    };
    const machine_ids = new Set(planned.output_machines.map(machine => machine.entity_id.id));
    return {
        target_production_rate: planned.target_production_rate,
        output_machine_state_machines: simulation_context.machines.filter(it => machine_ids.has(it.machine_state.entity_id.id)),
        output_inserters: planned.output_inserters.map(stateOf),
        all_output_inserters: planned.all_output_inserters.map(stateOf),
        output_cycle_plan: planned.output_cycle_plan,
    };
}

/**
 * `planOutputCycle` of the entities of a build and the crafts its prepare step made (none are read for a target that
 * counts an item destroyed): no simulation context is read
 */
export function plannedOutputCycleOf(config: Config, entity_registry: ReadableEntityRegistry, crafts: PreparedCrafts, logger: Logger,
    fractional_swings: boolean = false): PlannedCycleOfEntities {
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
    );
    return { ...outputs, output_cycle_plan };
}

/**
 * The output swings a cycle the output machines of a prepared build can make before they block, before the cycle plan
 * makes them whole (maxSwingsPossibleOf), as the planning run finds them; for a target that counts an item made
 */
export function maxSwingsOfPreparedBuild(config: Config, simulation_context: SimulationContext, logger: Logger, fractional_swings: boolean = false): Fraction {
    assert(config.setpoint.counts !== "destroyed", "a target that counts an item destroyed is planned with no prepare step");
    const outputs = outputsOfBuild(config, simulation_context.entity_registry);
    return maxSwingsPossibleOf(outputs.output_machines, craftsOfContext(simulation_context), outputs.output_inserters, config, logger, fractional_swings);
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
        target.counts === "made" ? `No machine with output item ${target.item} found`
            : `No machine takes ${target.item} in from outside the build to destroy it`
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

    const ignored = ignoredLcmItemsOf(config, output_cycle_plan);
    const ignored_ingredients = ignored.length > 0 ? ignored : undefined;
    const serializable_transfer_plan = EntityTransferCountMap.serialize(swing_counts, ignored_ingredients, output_cycle_plan.production_rate.exact_setpoint);
    const { computed_lcm } = serializable_transfer_plan;
    return {
        computed_lcm,
        recipe_lcm: config.overrides?.lcm ?? computed_lcm,
        serializable_transfer_plan,
    };
}

/**
 * An inserter clocked onto a belt has to stay enabled until its hand is full and dropped, but not until it is back:
 * a window still on when it returns lets it swing again onto the endless belt. An output taker from a container
 * dropping into another container also has a whole hand available on its return, so its window must end before
 * that next pickup too. Takers onto belts keep the belt drop timing.
 */
function clipBeltFillerWindows(
    history: InventoryTransferHistory,
    entity_registry: ReadableEntityRegistry,
    output_inserter_ids: Set<string>,
): InventoryTransferHistory {
    return new InventoryTransferHistory(new Map(Array.from(history.entries(), ([entity_id, transfers]) => {
        const entity = entity_registry.getEntityByIdOrThrow(entity_id);
        if (!Entity.isInserter(entity)) return [entity_id, transfers] as const;
        const belt_filler = !output_inserter_ids.has(entity_id.id)
            && EntityId.isMachine(entity.source.entity_id) && EntityId.isBelt(entity.sink.entity_id);
        const container_output = output_inserter_ids.has(entity_id.id)
            && EntityId.isChest(entity.source.entity_id) && EntityId.isChest(entity.sink.entity_id);
        if (!belt_filler && !container_output) return [entity_id, transfers] as const;
        const return_swing_ticks = entity.animation.rotation.ticks + 1;
        const min_window_ticks = entity.animation.pickup.ticks + 2;
        return [entity_id, transfers.map(transfer => ({
            ...transfer,
            tick_range: OpenRange.fromStartAndDuration(
                transfer.tick_range.start_inclusive,
                Math.min(
                    transfer.tick_range.duration().ticks,
                    Math.max(min_window_ticks, transfer.tick_range.duration().ticks - return_swing_ticks),
                ),
            ),
        }))] as const;
    })));
}

/**
 * Hands an inserter taking from a machine can start in one window: its window runs from `start` to
 * `start + swing * (hands - 1) + 1` inclusive, so `swing * (hands - 1) + 2` ticks (10 for a swing of 8), and that many
 * hands can start back to back.
 */
const HANDS_PER_MACHINE_WINDOW = 2;

/**
 * How many more hands than the machine needs the windows of an inserter taking from a machine allow. A hand the sink
 * has no room for is not taken, so a window can come up empty, and an egg biochamber refuses nutrients while its
 * output holds 14 or more eggs. Measured in the game on 2026-10-09 on the agricultural science build, which needs
 * 30.652 hands an inserter in 480 ticks on every clock: 40 hands let the egg biochambers run out of nutrients on the
 * 1- and 2-swing clocks, 44 never did. 44 / 30.652 is 1.435; the constant is applied to the hands the machine needs,
 * ingredients and fuel together, and not to the plan's, whose fuel is rounded up by a different amount on each clock.
 *
 * The simulator cannot tell a sufficient surplus from an insufficient one: its as-built check and long run pass 1.30,
 * which starved the 1- and 2-swing clocks of agricultural science in the game on 2026-10-09. The value rests on game
 * recordings of that one build.
 *
 * TODO: this is a fitted number. Derive it per build, or make it a setting the user controls (not done yet).
 */
const MACHINE_HANDS_SURPLUS = 1.43;

/** Ticks an output window stays on after its last planned pickup can start, well short of the next one */
const OUTPUT_WINDOW_LAST_PICKUP_TICKS = 4;

/**
 * In a build with inserters left always enabled, what the planning run did does not repeat: when its swings were
 * taken depends on when the free running inserters happened to deliver. Windows taken from that run are a little
 * off in every window cycle, and in game a build fell behind by a hand every few window cycles, or made a hand too many. So the
 * inserters at the two ends of such a build, which are the ones the clock still holds, get the windows of the plan
 * and not of the run:
 *
 * - the output inserter: one window at the start of every cycle, on until its last planned pickup can start. It
 *   swings every `animation.total` ticks, and a pickup it cannot start it does not make up for later, so the build
 *   makes at most its target, and the target while the machines keep up. A window as long as the swings took in the
 *   run, waits for the machine included, fits one swing more when the machine has product to spare.
 * - an inserter between machines that is not left always enabled (nutrients from a machine outside the loop): its
 *   needed hands a window cycle, fuel included, times `MACHINE_HANDS_SURPLUS`, as windows of two hands spread evenly.
 * - an inserter taking from a belt: its planned hands, fuel included and rounded up. Into the output machine they
 *   come in one window a cycle that opens with the output window; into any other machine as windows of one hand
 *   spread evenly over the window cycle. A hand its machine has no room for is not taken.
 */
function windowsOfThePlanWhereInsertersRunFree(
    history: InventoryTransferHistory,
    entity_registry: ReadableEntityRegistry,
    output_cycle_plan: OutputCyclePlan,
    window_cycle_ticks: number,
): InventoryTransferHistory {
    const always_enabled = new Set(alwaysEnabledInserters(entity_registry).map(it => it.entity_id.id));
    if (always_enabled.size === 0) {
        return history;
    }
    const target_item = output_cycle_plan.production_rate.machine_production_rate.item;
    const cycle_ticks = output_cycle_plan.total_duration.ticks;
    const result = new Map<EntityId, InventoryTransfer[]>(history.entries());
    const keyFor = (entity_id: EntityId) => Array.from(result.keys()).find(it => it.id === entity_id.id) ?? entity_id;

    for (const planned of output_cycle_plan.entity_transfer_map.values()) {
        const inserter = planned.entity;
        if (!Entity.isInserter(inserter)) {
            continue;
        }
        const source = entity_registry.getEntityByIdOrThrow(inserter.source.entity_id);
        const item_name = planned.item_transfers[0].item_name;

        if (Entity.isMachine(source) && source.output.item_name === target_item && !EntityId.isMachine(inserter.sink.entity_id)) {
            if (planned.total_transfer_count.getDenominator !== 1) {
                continue;
            }
            const swings = planned.total_transfer_count.getNumerator;
            const window_ticks = inserter.animation.total.ticks * (swings - 1) + OUTPUT_WINDOW_LAST_PICKUP_TICKS;
            const windows: InventoryTransfer[] = [];
            for (let cycle = 0; Math.floor(cycle * cycle_ticks) + window_ticks < window_cycle_ticks; cycle++) {
                const start = Math.floor(cycle * cycle_ticks);
                windows.push({ item_name: target_item, tick_range: OpenRange.from(start, start + window_ticks), amount: swings * planned.stack_size });
            }
            result.set(keyFor(inserter.entity_id), windows);
        } else if (Entity.isMachine(source) && EntityId.isMachine(inserter.sink.entity_id) && !always_enabled.has(inserter.entity_id.id)) {
            // Windows long enough to start two hands back to back, spread evenly over the window cycle, in number for the
            // surplus the sink's refusals need: a hand the machine has no room for is not taken, so what matters is that
            // there are never too few. The window count is not a count of hands: each window is given the amount it is
            // expected to carry, which is what the transfer table shows.
            const needed_hands = (planned.needed_transfer_count ?? planned.total_transfer_count).toDecimal() * window_cycle_ticks / cycle_ticks;
            const window_count = Math.max(1, Math.ceil(needed_hands * MACHINE_HANDS_SURPLUS / HANDS_PER_MACHINE_WINDOW - 1e-9));
            const window_ticks = Math.min(
                inserter.animation.total.ticks * (HANDS_PER_MACHINE_WINDOW - 1) + 1,
                Math.max(1, Math.floor(window_cycle_ticks / window_count) - 1),
            );
            const expected_amount = Math.max(1, Math.round(needed_hands * planned.stack_size / window_count));
            const windows: InventoryTransfer[] = [];
            for (let window = 0; window < window_count; window++) {
                const start = Math.floor(window * window_cycle_ticks / window_count);
                windows.push({ item_name, tick_range: OpenRange.from(start, Math.min(start + window_ticks, Math.floor(window_cycle_ticks) - 1)), amount: expected_amount });
            }
            result.set(keyFor(inserter.entity_id), windows);
        } else if (Entity.isBelt(source) && EntityId.isMachine(inserter.sink.entity_id)) {
            const sink = entity_registry.getEntityByIdOrThrow(inserter.sink.entity_id);
            const lane_stack_size = source.lanes.find(lane => lane.ingredient_name === item_name)?.stack_size ?? planned.stack_size;
            const pickup_ticks = Math.ceil(planned.stack_size / lane_stack_size);
            // On from the first item picked up until the hand is dropped, as the windows of a run are, and as long
            // again as a pickup takes, twice: in game a pickup starts a few ticks into its window, and behind another
            // inserter on the same belt it took 8 ticks and not 3 to fill the hand, while the gap that one left went by.
            // A window that closed on a partly filled hand left it for the next window, and the machine without fuel.
            const hand_ticks = pickup_ticks + inserter.animation.rotation.ticks + inserter.animation.drop.ticks + 2 * pickup_ticks;
            const swing_ticks = pickup_ticks + 2 * inserter.animation.rotation.ticks + inserter.animation.drop.ticks;
            const windows: InventoryTransfer[] = [];
            if (Entity.isMachine(sink) && sink.output.item_name === target_item) {
                // The output machine takes nothing while its output is full, which it is until the output inserter
                // swings: its hands come in one window that opens with the output window of every cycle.
                const hands = Math.ceil(planned.total_transfer_count.toDecimal() - 1e-9);
                const window_ticks = Math.min(swing_ticks * (hands - 1) + hand_ticks, Math.floor(cycle_ticks) - 1);
                for (let cycle = 0; Math.floor(cycle * cycle_ticks) + window_ticks < window_cycle_ticks; cycle++) {
                    const start = Math.floor(cycle * cycle_ticks);
                    windows.push({ item_name, tick_range: OpenRange.from(start, start + window_ticks), amount: hands * planned.stack_size });
                }
            } else {
                const hands = Math.ceil(planned.total_transfer_count.toDecimal() * window_cycle_ticks / cycle_ticks - 1e-9);
                for (let hand = 0; hand < hands; hand++) {
                    const start = Math.floor(hand * window_cycle_ticks / hands);
                    windows.push({ item_name, tick_range: OpenRange.from(start, Math.min(start + hand_ticks, Math.floor(window_cycle_ticks) - 1)), amount: planned.stack_size });
                }
            }
            result.set(keyFor(inserter.entity_id), windows);
        }
    }
    return new InventoryTransferHistory(result);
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
        const items = Array.from(inserter.filtered_items).join(", ");
        throw new Error(
            `Inserter ${inserter.entity_id.number} puts ${items} onto belt ${inserter.sink.entity_id.number}, `
            + `but nothing in the configuration takes it off. Make it an export belt with a consumption rate (items/s) on that lane.`
        );
    }
}

/**
 * Belt lanes with a consumption rate must be filled at that rate (outside consumers would run dry otherwise).
 * Returns the belts that fell short over the window cycle, by item (see exportedItemsOf).
 */
function exportedLanesShortOfConsumption(
    entity_registry: ReadableEntityRegistry,
    history: InventoryTransferHistory,
    output_inserter_ids: Set<string>,
    window_cycle_ticks: number,
): ExportShortfall[] {
    const moved = new Map<string, number>();
    for (const [entity_id, transfers] of history.entries()) {
        for (const transfer of transfers) {
            const key = `${entity_id.id}|${transfer.item_name}`;
            moved.set(key, (moved.get(key) ?? 0) + transfer.amount);
        }
    }
    return exportShortfallsOfWindowCycle(exportedItemsOf(entity_registry, output_inserter_ids),
        (inserter_id, item) => moved.get(`${inserter_id}|${item}`) ?? 0, window_cycle_ticks, LCM_STABILITY_TOLERANCE);
}

/**
 * Every inserter and drill runs on a fixed clock of a whole-tick window cycle (or always on), as in a clock-only
 * check, so the simulation is deterministic with that window cycle and a repeated state repeats forever.
 */
function isPurelyClocked(config: Config, window_cycle_ticks: number): boolean {
    return Number.isInteger(window_cycle_ticks) && isClockedThroughout(config, window_cycle_ticks);
}

/** Every inserter and drill is always enabled, or on windows of a clock of this window cycle, whole ticks or not */
function isClockedThroughout(config: Config, window_cycle_ticks: number): boolean {
    const fixed = (control: EnableControlOverrideConfig | undefined) => control !== undefined && (
        control.mode === "ALWAYS"
        || (control.mode === "CLOCKED" && control.window_cycle_ticks === window_cycle_ticks)
    );
    return config.inserters.every(inserter => fixed(inserter.overrides?.enable_control))
        && (config.drills?.configs ?? []).every(drill => fixed(drill.overrides?.enable_control));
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
 * The part of the time each machine crafts in the plan, by machine id: what its planned inserters take of its main
 * product in a cycle, over what it makes in a cycle when it never stops. A machine nothing planned takes from is left
 * out.
 */
function plannedCraftingShares(entity_registry: ReadableEntityRegistry, output_cycle_plan: OutputCyclePlan): Map<string, number> {
    const taken_per_cycle = new Map<string, number>();
    for (const [, transfer_count] of output_cycle_plan.entity_transfer_map.entries()) {
        const inserter = transfer_count.entity;
        if (!Entity.isInserter(inserter)) {
            continue;
        }
        const source = entity_registry.getEntityById(inserter.source.entity_id);
        if (source === null || !Entity.isMachine(source)) {
            continue;
        }
        const item_name = source.output.item_name;
        const hands = transfer_count.item_transfers.find(it => it.item_name === item_name)?.transfer_count.toDecimal() ?? 0;
        taken_per_cycle.set(source.entity_id.id, (taken_per_cycle.get(source.entity_id.id) ?? 0) + hands * handSizeFor(inserter, item_name));
    }

    const shares = new Map<string, number>();
    for (const machine of entity_registry.getAll().filter(Entity.isMachine)) {
        const taken = taken_per_cycle.get(machine.entity_id.id);
        const made_per_cycle = machine.output.production_rate.amount_per_tick.toDecimal() * output_cycle_plan.total_duration.ticks;
        if (taken !== undefined && taken > 0 && made_per_cycle > 0) {
            shares.set(machine.entity_id.id, Math.min(1, taken / made_per_cycle));
        }
    }
    return shares;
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
 * consumption a dead end there, whatever end it states (withEveryLaneEnd); null where the prepare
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
    // where the core is installed in core mode, its prepare of the same config (core-check.ts), else TypeScript's
    const dead_end = withEveryLaneEnd(config, "dead_end");
    const core = corePrepare(dead_end, true);
    if (core !== undefined) return new Map(core.crafts);
    const simulation_context = SimulationContext.fromConfig(dead_end);
    new PrepareStep(simulation_context).execute();
    return new Map(craftsOfContext(simulation_context));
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
        logger?.log(`Output machine ${output_machine.entity_id.id} crafted ${output_crafted} ${output_item_name}`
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
    const plan = OutputCyclePlan.create(target_production_rate, entity_registry, config, max_swings_possible, config.overrides ?? {}, undefined, fractional_swings);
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
    const returned = comes_back ? machine.outputs.find(output => output.item_name === target.item)?.amount_per_craft ?? fraction(0) : fraction(0);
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

class PickupStartAtTheTake {
    /** The machines belt-fed inserters drop into, with the tick their block was last taken down (-1 for none yet) */
    private readonly lifted = new Map<string, number>();
    /** The pickups counted from the take so far, warm-up included */
    public given = 0;

    constructor(private readonly context: SimulationContext) {
        for (const inserter of context.inserters) {
            const definition = inserter.inserter_state.inserter;
            if (EntityId.isBelt(definition.source.entity_id) && EntityId.isMachine(definition.sink.entity_id)) {
                this.lifted.set(definition.sink.entity_id.id, -1);
            }
        }
    }

    public watches(machine_id: string): boolean {
        return this.lifted.has(machine_id);
    }

    /** At the end of each of its ticks, after its Wakes: whether the take of this tick took it down from its block */
    public observerOf(machine_state: MachineState): EntityObserver<CraftingStatus> {
        const id = machine_state.entity_id.id;
        let blocked = machine_state.wakes.outputBlockedAfterLastTick;
        return {
            onTick: () => {
                const now = machine_state.wakes.outputBlockedAfterLastTick;
                if (blocked && !now) this.lifted.set(id, this.context.tick_provider.getCurrentTick());
                blocked = now;
            },
        };
    }

    /** One tick for a pickup after a wait at the sink whose block was taken down in the tick before; none for others */
    public leadOf(inserter_state: InserterState): ((from: InserterPhase) => number) | undefined {
        const sink = inserter_state.inserter.sink.entity_id.id;
        if (!EntityId.isBelt(inserter_state.inserter.source.entity_id) || !this.lifted.has(sink)) return undefined;
        return from => {
            const waited = from === InserterPhase.WAITING_FOR_SINK || (from === InserterPhase.IDLE && inserter_state.waits_for_sink);
            if (!waited || this.lifted.get(sink) !== this.context.tick_provider.getCurrentTick() - 1) return 0;
            this.given++;
            return 1;
        };
    }
}

/**
 * The observers that feed a run's two histories, onto every entity of its context: per inserter its transfer tracker,
 * its state transition tracker and, with `factorio_states`, the tracker of the state the game shows; per machine the
 * last two; per drill the transfer tracker where it mines into a machine, then the last two. Each history is made
 * here, and the observers are collected as they are added, to be taken off together when the run is over.
 */
function attachHistoryObservers(
    simulation_context: SimulationContext,
    relative_tick_provider: TickProvider,
    factorio_states: boolean,
    pickup_start: PickupStart,
): {
    inventory_transfer_history: InventoryTransferHistory;
    state_transition_history: StateTransitionHistory;
    history_observers: ReadonlySet<object>;
    pickup_leads: PickupStartAtTheTake | null;
} {
    const inventory_transfer_history = new InventoryTransferHistory();
    const state_transition_history = new StateTransitionHistory();
    const history_observers = new Set<object>();
    const attach = <S extends number>(observers: Observers<S>, observer: EntityObserver<S>) => {
        observers.add(observer);
        history_observers.add(observer);
    };

    const pickup_leads = pickup_start === "entry" ? null
        : new PickupStartAtTheTake(simulation_context);
    simulation_context.machines.forEach(it => {
        if (pickup_leads?.watches(it.machine_state.entity_id.id)) attach(it.observers, pickup_leads.observerOf(it.machine_state));
    });
    simulation_context.inserters.forEach(it => {
        attach(it.observers, new InserterTransferTracker(relative_tick_provider, it.inserter_state, inventory_transfer_history,
            pickup_leads?.leadOf(it.inserter_state)));
        const recorder = state_transition_history.recorderFor(it.inserter_state.entity_id, "inserter");
        attach(it.observers, new StateTransitionTracker(relative_tick_provider, recorder, inserterStatusOf));
        if (factorio_states) {
            attach(it.observers, new FactorioStateTracker(relative_tick_provider, () => factorioInserterState(it.inserter_state, it.sink_state), recorder));
        }
    });

    simulation_context.machines.forEach(it => {
        const recorder = state_transition_history.recorderFor(it.machine_state.entity_id, "machine");
        attach(it.observers, new StateTransitionTracker(relative_tick_provider, recorder, machineStatusOf));
        if (factorio_states) {
            attach(it.observers, new FactorioStateTracker(relative_tick_provider, () => factorioMachineState(it.machine_state), recorder));
        }
    });

    simulation_context.drills.forEach(it => {
        const sink_machine = simulation_context.entity_registry.getEntityByIdOrThrow(it.drill_state.drill.sink_id);
        // a drill into a chest has no transfers to record: its windows are made from its takers' (see chestDrillWindows)
        if (Entity.isMachine(sink_machine)) {
            attach(it.observers, new DrillTransferTracker(it.drill_state.drill, sink_machine, relative_tick_provider, inventory_transfer_history));
        }
        const recorder = state_transition_history.recorderFor(it.drill_state.entity_id, "drill");
        attach(it.observers, new StateTransitionTracker(relative_tick_provider, recorder, drillStatusOf));
        if (factorio_states) {
            attach(it.observers, new DrillStateTracker(relative_tick_provider, it.drill_state, recorder));
        }
    });

    return { inventory_transfer_history, state_transition_history, history_observers, pickup_leads };
}
