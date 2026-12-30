import type { Config, EnableControlOverrideConfig } from '../../config';
import type { LaneCheckObserver } from '../shared-lanes/lane-check-observer';
import type { ItemRef } from '../../data/item-ref';
import type { WitnessSummary } from './takt-output-witness-helpers';
import type { InserterTimetableRecord } from '../run-log/timetable';
import type { TaktStepAttempt } from '../run-log/maker-log';
import type { Ratio } from '../../entities/traits/ratio';
import type { BuildCopies } from '../sequence/build-copies';
import type { SwingWindowCyclePruning } from './clock-window-cycle-limit';
import type { NotMadeClock } from '../explain/why-not-stable';
import type { ClockAlternativeRun } from '../alternatives/alternatives-types';
import type { MakerLogSink } from '../run-log/maker-log';
import type { InserterClock, UnusedMachine } from '../sequence/unplanned-inserter-clock';
import type { ConfirmationCutEvent } from '../trial/confirmation-cut';
import type { MovingPickupPhases } from '../trial/moving-pickup-phase-starts';
import type { Duration, OpenRange } from '../../data-types';
import type { EntityRegistry } from '../../entities';
import type { InserterHandContents } from '../../state';
import type { ClockSchedule, DeciderOrder, SubtickClock } from '../installation';
import type { FactorioBlueprint } from '../../blueprints/blueprint';
import type { EntityTransferCountMap, SerializableTransferPlan } from '../sequence/cycle/swing-counts';
import type { CraftingMargin, RandomAmountMargin } from '../candidates/random-margins';
import type { ExhaustPlan } from '../candidates/exhaust';
import type { InventoryTransferHistory } from '../sequence/inventory-transfer-history';
import { OutputCyclePlan, plannedWithFractionalSwings, usesEqualOutputShares } from '../sequence/cycle/output-cycle';
import type { TakerOrder } from '../trial/taker-order';
import type { FullOutputChest } from '../trial/full-output-chests';
import type { ExportShortfall } from '../trial/export-delivery';
import type { Logger } from '../../common/logger';
import type { FuelLevelSeries, FuelPlan } from '../explain/fuel-view';
import type { StockDetail, StockRecording } from '../wake-ups/machine-stock';
import type { WakeCount, WakeCountRequest } from '../wake-ups/wake-count';
import type { TimelineRecording, TimelineRecordingOptions } from '../run-log/timeline-recording';
import type { DisturbanceTrialOptions, LossOutcome } from '../trial/disturbance-trial';
import type { SerializableTransferHistory } from '../sequence/transfer-history-serializer';
import type { MachineFactsEntry } from '../explain/insights-core';
import type { CompactStateTransitionHistory, PortableStateTransitionHistory } from '../sequence/compact-history';
import type { TimeStudyWindowsReport } from '../candidates/time-study-windows';
import type { SearchReport } from '../candidates/search';
import type { ClockBelt, SerializableClockWindows } from '../clock/clock';
import type { ChestDrillClock } from '../generate/chest-drill-windows';
import type { FindPreviewObserver } from '../run-log/find-production-preview';
import type { SourceControl } from '../clock/strategy-catalog';
import type { AlwaysOnReasons } from '../clock/enable-control-router';
import type { AsBuiltStabilityCheck } from '../assessment';
import type { LateOutputHandsCheck, RawTransferRecord, StateRepeat } from './unclocked-run-build';
import type { PickupStart, RunOutputCycle, TransferPlan } from './unclocked-run-helpers';

export type EntityEnableControlOverrideMap = Map<string, EnableControlOverrideConfig>;

export const trial_wiring = Symbol("trialWiring");

type TrialWiring = (windows: ReadonlyMap<string, OpenRange[]>, clocks: ReadonlyMap<string, InserterClock>) => ReadonlySet<string> | undefined;

export type TrialConfig = Config & { [trial_wiring]?: { resolve: TrialWiring; unused: readonly UnusedMachine[]; memo_key: number } };

let next_trial_wiring_key = 0;

/** Where the candidate comes from an export or its plan, the build runs only the inserter windows it wires, and never those `unused` has off. */
export function withTrialWiring(config: Config, wiring: TrialWiring, unused: readonly UnusedMachine[] = []): TrialConfig {
    return { ...config, [trial_wiring]: { resolve: wiring, unused, memo_key: next_trial_wiring_key++ } };
}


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
    /** Every window within the first `modulus` ticks, where there are several */
    windows?: readonly { start: number; end: number }[];
}



export function serializeInserterClocks(clocks: ReadonlyMap<string, InserterClock>): Record<string, SerializableInserterClock> | undefined {
    if (clocks.size === 0) {
        return undefined;
    }
    return Object.fromEntries(Array.from(clocks, ([id, clock]) => [id, {
        kind: clock.kind,
        modulus: clock.modulus,
        own_clock: clock.own_clock,
        window: { start: clock.window.start_inclusive, end: clock.window.end_inclusive },
        ...(clock.windows !== undefined && { windows: clock.windows.map(window => ({ start: window.start_inclusive, end: window.end_inclusive })) }),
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
    /** With its own reason texts, so a kept or sent result reads the same outside the process that made it */
    state_transition_history: PortableStateTransitionHistory;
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
    /** The run kept up, and does not hold only because a container of the build may fill: the text that says so (`containerDeadlockRiskText`) */
    container_deadlock_risk?: string;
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
    primitive_grouped_attempt?: import("../candidates/round-robin-polling-primitive-policy").PrimitiveRoundRobinPollingAttemptReport;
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
    secondary_planning?: import("../candidates/round-robin-polling-primitive-policy").SecondaryPlanningProvenance;
    /** Internal AUTO scheduling provenance; never an imported or saved user override. */
    primitive_round_robin_polling?: import("../candidates/round-robin-polling-primitive-policy").PrimitiveRoundRobinPollingPolicy;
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
    /** The machines that the target does not need; absent when there are none */
    unused_machines?: UnusedMachine[];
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
    region_layer?: import("../alternatives/region-layer").RegionLayerDecision;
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
export interface GenerateClockOptions extends Pick<RunOptions, "exact_output_hands" | "one_output_cycle"> {
    /** Internal search boundary. Nested region runs inherit the search mode but never stop early. */
    search_stage?: "find" | "improve" | "full";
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
    onProgress?: (progress: GenerationProgress) => void;
    /** Called when an assessed run is available. The final listing can replace or leave out an ordinary clock. */
    onClockArrival?: (run: ClockAlternativeRun) => void;
    /** Called with a short description of the current sub-step (clock-only checks, observed window derivation) */
    onProgressDetail?: (detail: string) => void;
    /** Called with each clock alternative that could not be made, and the generator's reason */
    onNotMade?: (clock: NotMadeClock) => void;
    /**
     * Called with each event of the maker log (maker-log.ts): what each maker made and why clocks were dropped. Read by
     * `generateClockAlternatives` only; with none, nothing is logged or timed, and no result changes.
     */
    makerLog?: MakerLogSink;
    /**
     * Called with each check of the shared lanes the generation makes, and each call that makes no rows (lane-check-observer.ts):
     * programmatic only, observer only. Read by `generateClockAlternatives`; with none, no event is made and no result changes.
     */
    onLaneCheck?: LaneCheckObserver;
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
    onConfirmationCut?: (cut: ConfirmationCutEvent) => void;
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
     * window cannot feed on their latch alone (`EnableControlFactory`): asked for by `unclockedRun` where its first planning
     * run falls short. Such a run also counts its output over its warm-up's repeat (`BuildRun.late_output_hands_check`).
     */
    fill_late_output_hands?: true;
    /** With `fill_late_output_hands`, free the belt-fed inputs too: asked for where a run without it is not kept */
    belt_inputs_on_latch?: true;
    /**
     * For a planning run: hold each output inserter to its planned hands alone, and refill the output machines from below
     * the insertion limit. It changes only that run's controls, not the planned hands: a replay of its windows needs none.
     */
    exact_output_hands?: true;
    /** With `exact_output_hands`, give no machine an output cycle of its own: all open on the plan's */
    one_output_cycle?: true;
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
     * Run the output belt the config states (`output_belt`, crafting/shared-lanes/output-belt-run.ts) in place of each drop tile's own lane,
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
    /** Leave out the output-line hand trace, which most callers do not read; `outputLinesOfRun` asks for the run again where one does */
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
     * a build on fixed clocks repeats forever from a repeated state (see execution/repeat.rs of the core), so the bins
     * recorded to there say everything the full run would. The repeat is reported in `state_repeat`. Only read when
     * `simulate_window_cycles` is more than 1, and only on a build whose every control is a fixed clock (see
     * `provenRepeatBin`); any other run is never cut short.
     */
    detect_repeat?: boolean;
    /** With `detect_repeat` and `machine_stock`: also record the repeat after the one that ends the run, on a copy of its state (`BuildRun.next_repeat_stock`) */
    record_next_repeat?: true;
    /** With `machine_stock`: the core counts the wake-ups of the recording (`BuildRun.wake_count`) */
    wake_count?: WakeCountRequest;
    /** End the run at the first of these bins (from `from_tick` on) whose output is off `expected` by more than `tolerance` */
    stop_off_output?: { from_tick: number; bin_ticks: number; expected: number; tolerance: number };
    observe_repeat_proof?: true;
    /**
     * Sample the run at the listed window-cycle boundaries in increasing order. A stop index ends the
     * recorded span at that boundary. The stability check then observes the remaining repeat. Where the state repeats over
     * more than one window cycle, each boundary comes that repeat less one window cycle later, also after the recorded span.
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
    /** The clocks of the inserters outside the plan (fuel, by-product and off), as the plan made them */
    inserter_clocks: Map<string, InserterClock>;
    /** The machines that the target does not need, as the plan found them */
    unused_machines?: UnusedMachine[];
    /** The window cycle of the clock */
    duration: Duration;
    /** What was recorded: `simulate_window_cycles` window cycles, or less when `detect_repeat` ended the run at a repeat */
    recorded_duration: Duration;
    /** The ticks the run was given: the warm-up and the recorded window cycles (a run that ended at a repeat took fewer) */
    ticks_simulated: number;
    /** The repeat that ended the recorded run early, when `detect_repeat` found one */
    state_repeat?: StateRepeat;
    repeat_proof?: import("../assessment").RepeatProof;
    /** The transfers of the recorded run, as the windows of the plan are read off them */
    final_history: InventoryTransferHistory;
    /** The state transitions of the recorded run, sealed when it ended */
    state_transition_history: CompactStateTransitionHistory;
    fuel_levels: FuelLevelSeries[] | undefined;
    machine_stock: StockRecording | undefined;
    /** With `record_next_repeat`, on a run that ended at its repeat: `machine_stock` with the repeat after it and one tick more */
    next_repeat_stock?: StockRecording;
    /** With the option `wake_count`: the counts over the repeat after the one that ended the run, else over what follows its first third */
    wake_count?: WakeCount;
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
    /** In a planning run with late output hands: whether the run moves its output over the repeat its warm-up proved (`lateOutputHandsCheckOf`) */
    late_output_hands_check?: LateOutputHandsCheck;
}
