import { FactorioDataService } from '../../data/factorio-data-service';
import { ItemSet, compareItems } from '../../data/item-ref';
import type { ItemRef } from '../../data/item-ref';
import { withOutputLinesFrom } from './core-result';
import type { InserterTimetableRecord } from '../run-log/timetable';
import { assertOutputTransferGenerationSupported } from '../../config/output-transfer-generation';
import { backendRun, orbitJudgingOn, currentRunMemo } from './run-backend';
import type { Config } from '../../config';
import { judgedStartOf } from '../../config/schema';
import { assertInserterCoverage } from '../../config/inserter-coverage-validator';
import { assertRecipesKnown } from '../../config/unknown-recipe';
import { validateCopies } from '../../config/copies-validator';
import { assertOwnWindowsOpen, assertOwnWindowsSupplied, ownWindowsOf } from '../../config/outside-supply';
import { assertFlowAlongCopySpacing } from '../shared-lanes/shared-lane-lanes';
import { assertFeasible } from './feasibility/assert-feasible';
import { assertLaneCapacity } from '../../config/lane-capacity-validator';
import { InserterClock, byProductOnlyInserters, fuelOnlyInserters } from '../sequence/unplanned-inserter-clock';
import { fillsAreObserved } from '../generate/fill-report';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import type { Duration, OpenRange } from '../../data-types';
import { Entity, EntityRegistry, EntityId, ReadableEntityRegistry } from '../../entities';
import Fraction from '../../data-types/fraction';
import { namesWindowInserters } from '../installation';
import { assertSeparateResultHands } from './allocation/exhaust';
import { InventoryTransferHistory, windowHistoryOf, type WindowTransferHistory } from '../sequence/inventory-transfer-history';
import { OutputCyclePlan, usesEqualOutputShares } from '../sequence/cycle/output-cycle';
import { Logger, default_logger } from '../../common/logger';
import type { FuelLevelSeries } from '../explain/fuel-view';
import type { StockRecording } from '../wake-ups/machine-stock';
import type { TimelineRecording } from '../run-log/timeline-recording';
import type { LossOutcome } from '../trial/disturbance-trial';
import { SerializableTransferHistory, serializeTransferHistory } from '../sequence/transfer-history-serializer';
import type { MachineFactsEntry } from '../explain/insights-core';
import { machineFactsOfEntity } from '../../entities/traits/machine-facts-of';
import type { CompactStateTransitionHistory } from '../sequence/compact-history';
import { RUN_MEMO_MIN_TICKS, RunMemo, shortSampledStart } from './run-memo';
import { canonicalKey } from './canonical-key';
import { checkedBuildKey, PassedBuilds } from './passed-builds';
import { MAX_SAMPLED_START_KEY_CHARACTERS, sampledStartInputs, type SampledStart } from './sampled-start-memo';
import { shortStartKey, type ShortStartMemo } from './short-start-memo';
import { countRunMemoHit, runsThatMakeWindows, withSampledRunWork, withTickPurpose } from '../run-log/tick-ledger';
import { withTrialWiring } from './unclocked-run-types';
import { setFractionalStart } from './fractional-starts';
import type { BuildRun, GenerateClockOptions, RunOptions, SimulationStabilityCheck } from './unclocked-run-types';
import { withContainerWindows, type ContainerWindows } from "./container-windows";
import { alwaysEnabledByConfig, outputsOfBuild, windowsFromHistory } from './unclocked-run-helpers';
import type { PickupStart } from './unclocked-run-helpers';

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




function runBuildFrom(configuration: Config, options: RunOptions): BuildRun {
    const memo = currentRunMemo();
    // A memo hit returns the saved run before dispatching another native request.
    const kept = memo !== undefined && RunMemo.accepts(options);
    // where the memo may keep the run (by its ticks), the backend makes it whole at once only where the config's histories
    // are asked at once (run-backend.ts `historiesAskedAtOnce`); a kept unread run asks them when a later caller reads them
    const made = () => {
        // Preflight retains the generator's validation order before sending the request.
        assertTheRunChecks(configuration, options);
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




/** The build checks a generation and `validateConfig` both make first, in this order: each throws its own refusal */
export function assertBuildChecks(config: Config): void {
    assertRecipesKnown(config);
    assertOutputTransferGenerationSupported(config);
    assertInserterCoverage(config);
    assertOwnWindowsSupplied(config);
    assertOwnWindowsOpen(config);
    validateCopies(config);
    assertFlowAlongCopySpacing(config);
    assertFeasible(config);
}

const passed_builds = new PassedBuilds(32, 4 * 1024 * 1024);
/** The configs that a check refused: they are checked each time, so that each refusal is thrown and logged again */
const refused_configs = new WeakSet<Config>();

/**
 * Preserve the generator's validation order and user-facing diagnostics before native simulation.
 * The clocks tried on a build differ in their ticks alone, of which a check reads only whether a window can open, so a build is
 * checked once for all of them (`checkedBuildKey`).
 * Callers can change a config in place, so what the checks read is compared each time.
 */
function assertTheRunChecks(config: Config, options: Pick<RunOptions, "cold_start" | "logger">): void {
    if (refused_configs.has(config)) return checkTheRun(config, options);
    const key = checkedBuildKey(config, options.cold_start === true);
    if (key !== null && passed_builds.has(key)) return;
    try {
        checkTheRun(config, options);
    } catch (error) {
        refused_configs.add(config);
        throw error;
    }
    if (key !== null && passesAsNewConfig(config, options)) passed_builds.keep(key);
}

/**
 * Whether the build passes as a new object too. Some answers are kept by config object (`assertFeasible`, `traitsOf`), so a
 * config that was changed in place can pass by what it was before, which says nothing about the build it is now.
 */
function passesAsNewConfig(config: Config, { cold_start }: Pick<RunOptions, "cold_start">): boolean {
    try {
        checkTheRun({ ...config }, { cold_start });
        return true;
    } catch {
        return false;
    }
}

function checkTheRun(config: Config, options: Pick<RunOptions, "cold_start" | "logger">): void {
    assertBuildChecks(config);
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




const sampled_options = new Set(["cold_start", "without_output_lines", "fill_start", "output_belt", "window_cycle_ticks", "factorio_states", "fractional_swings", "orbit_judging"]);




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
    const key = shortStartKey(configuration, read, audit, FactorioDataService.data_revision);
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




/** Apply run policy before memoization. */
export function seamOptionsOf(config: Config, asked: RunOptions): RunOptions {
    const options = withTheStartOf(config, asked);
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




/** What a planning run with late output hands moved over the repeat its warm-up proved (`lateOutputHandsCheckOf`) */
export interface LateOutputHandsCheck {
    /** The window cycles the warm-up's state repeats over, but for the stock of a chest that only fills; undefined where it proved no repeat */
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
    /** With the record_next_repeat option (`BuildRun.next_repeat_stock`) */
    next_repeat_stock?: StockRecording;
    /** With the wake_count option (`BuildRun.wake_count`) */
    wake_count?: BuildRun["wake_count"];
    /** With the disturbance_trial option: what the build made after each trial of the loss */
    disturbance_trial?: LossOutcome;
    /** With the detect_repeat option: the repeat that ended the recorded run early, when one was found */
    state_repeat?: StateRepeat;
    repeat_proof?: import("../assessment").RepeatProof;
}




/** The facts of every machine of a context, in its order: each machine's traits are built once, from the configuration it keeps, and projected */
export function machineFactsOfRegistry(registry: EntityRegistry): MachineFactsEntry[] {
    return registry.getAll().filter(Entity.isMachine).map(machine => ({
        entity_id: machine.entity_id.id,
        facts: machineFactsOfEntity(machine),
    }));
}




export function trialRunOf(run: BuildRun): TrialRun {
    let serialized: SerializableTransferHistory | undefined;
    return withOutputLinesFrom({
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
        ...(run.next_repeat_stock && { next_repeat_stock: run.next_repeat_stock }),
        ...(run.wake_count && { wake_count: run.wake_count }),
        ...(run.timetable && { timetable: run.timetable }),
        disturbance_trial: run.disturbance_trial,
    }, run);
}




/** The options of GenerateClockOptions the planning run itself reads, and where its led pickups count from (see `RunOptions`) */
type UnclockedRunOptions = Pick<GenerateClockOptions, "logger" | "factorio_states" | "fractional_swings" | "exact_output_hands" | "one_output_cycle">
    & Pick<RunOptions, "equal_output_shares"> & { pickup_start?: PickupStart; final_hand_drops?: string; container_windows?: ContainerWindows };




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
    const logger = options.logger ?? default_logger;
    const asked: RunOptions = { ...(options.final_hand_drops && { final_hand_drops: options.final_hand_drops }), logger, factorio_states: options.factorio_states,
        ...(options.fractional_swings === true && { fractional_swings: true }),
        ...(options.equal_output_shares === true && { equal_output_shares: true }),
        ...(options.exact_output_hands === true && { exact_output_hands: true }),
        ...(options.one_output_cycle === true && { one_output_cycle: true }),
        ...(options.pickup_start !== undefined && { pickup_start: options.pickup_start }) };
    const first = withTickPurpose("planning", () => runBuild(config, asked));
    const { run, planning_inputs } = withTickPurpose("planning", () => withLateOutputHandsFilled(config, asked, first, logger));
    // Throws LaneCapacityError if one unit asks a belt lane for more than it carries; after the run, so the planner's
    // own refusal of the target comes first
    assertLaneCapacity(config, usesEqualOutputShares(run.output_cycle_plan) ? run.output_cycle_plan : undefined);
    const { entity_registry, final_history, always_enabled_by_config } = run;
    const unslacked_windows = withContainerWindows(windowsFromHistory(final_history, entity_registry, always_enabled_by_config), config, run,
        options.container_windows ?? "together");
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
    for (const entity of [
        ...fuelOnlyInserters(entity_registry),
        ...byProductOnlyInserters(entity_registry),
        ...entity_registry.getAll().filter(Entity.isInserter).filter(inserter => run.inserter_clocks.get(inserter.entity_id.id)?.kind === "off"),
        ...ownWindowsOf(config).map(({ type, number }) => entity_registry.getEntityByIdOrThrow(type === "drill" ? EntityId.forDrill(number) : EntityId.forInserter(number))),
    ]) {
        if (Entity.isInserter(entity)) item_names.set(entity.entity_id.id, Array.from(entity.filtered_items).sort(compareItems));
        else if (Entity.isDrill(entity)) item_names.set(entity.entity_id.id, [entity.item.name]);
    }
    const trial_config = withTrialWiring(config, (windows, clocks) => {
        const { output_cycle_plan, entity_registry } = run;
        const names = (id: EntityId) => namesWindowInserters(id, output_cycle_plan, clocks, entity_registry);
        if (Array.from(windows.keys()).every(key => names(entity_ids.get(key)!))) {
            return undefined;
        }
        const wired = new Set(windowsInBlueprint(windows, entity_ids, output_cycle_plan, clocks, entity_registry).keys());
        for (const [id, clock] of clocks) if (clock.own_clock) wired.add(id);
        return wired;
    }, run.unused_machines);
    return { config: trial_config, logger, run, unslacked_windows, item_names, entity_ids, planning_inputs };
}




/**
 * The plan of a build whose planning run falls short of its output while an output inserter's hand is filled only after
 * the window it gets (`EnableControlFactory.late_output_hands`), made once more with such inserters held to their
 * planned hand alone from the window cycle's start, and the chest-fed inputs of their machines that one window cannot feed
 * on their latch alone (`fill_late_output_hands`): kept where it moves its output over the repeat its warm-up proved
 * (`LateOutputHandsCheck`). Where it is not kept and a belt feeds a machine, a third plan runs such belt-fed inputs on
 * their latch too (`belt_inputs_on_latch`), kept on the same condition; else the first plan stands. The first plan is
 * judged over its own repeat too: one that drops a hand only every other window cycle can move its whole output in the
 * one that is recorded. A plan that moves its output is never made again.
 */
function withLateOutputHandsFilled(config: Config, asked: RunOptions, run: BuildRun, logger: Logger): Pick<UnclockedRun, "run"> & { planning_inputs: RunOptions } {
    const short = (check: SimulationStabilityCheck) => check.actual_output_items < check.expected_output_items;
    const first = run.late_output_hands_check;
    const short_over_repeat = first?.output_items !== undefined && first.expected_items !== undefined
        && !first.holds && first.output_items < first.expected_items;
    if (run.late_output_hands.size === 0 || !short(run.stability_check) && !short_over_repeat) {
        return { run, planning_inputs: asked };
    }
    const moved = short(run.stability_check) ? `${run.stability_check.actual_output_items} of ${run.stability_check.expected_output_items}`
        : `${first?.output_items} of ${first?.expected_items} over a repeat of ${first?.repeat_window_cycles} periods`;
    const late_hands = Array.from(run.late_output_hands).join(", ");
    const belt_fed = run.entity_registry.getAll().some(entity => Entity.isInserter(entity)
        && EntityId.isBelt(entity.source.entity_id) && EntityId.isMachine(entity.sink.entity_id));
    const filled_late: RunOptions = { ...asked, fill_late_output_hands: true };
    for (const planning_inputs of [filled_late, ...(belt_fed ? [{ ...filled_late, belt_inputs_on_latch: true as const }] : [])]) {
        const filled = runBuild(config, planning_inputs);
        const check = filled.late_output_hands_check;
        const kept = check?.holds === true;
        const over_repeat = check?.output_items === undefined
            ? `no repeat counted (periods of the repeat: ${check?.repeat_window_cycles ?? "none proved"})`
            : `${check.output_items} of ${check.expected_items} over a repeat of ${check.repeat_window_cycles} periods`;
        logger.log(`Planning run: ${moved} with the hands of ${late_hands} filled after their windows; planned again with those hands `
            + `filled from the period's start${planning_inputs.belt_inputs_on_latch ? " and belt-fed inputs on their latch alone" : ""}: ${over_repeat}, ${kept ? "kept" : "not kept"}`);
        if (kept) return { run: filled, planning_inputs };
    }
    return { run, planning_inputs: asked };
}




/**
 * The windows that get a combinator in the blueprint: those of the drills, of the inserters in the plan and of the inserters
 * with a clock. Any other inserter is always enabled there, also one with the windows of a planned inserter: it is left out
 * before windows are joined into one combinator (`windowTransferHistory`). The checks of a clock and its export both read
 * the wiring here.
 */
export function windowsInBlueprint(
    windows: ReadonlyMap<string, OpenRange[]>,
    entity_ids: ReadonlyMap<string, EntityId>,
    output_cycle_plan: OutputCyclePlan,
    inserter_clocks: ReadonlyMap<string, InserterClock>,
    entity_registry: ReadableEntityRegistry,
): Map<string, OpenRange[]> {
    return new Map(Array.from(windows).filter(([key]) => {
        const id = entity_ids.get(key)!;
        return EntityId.isDrill(id) || namesWindowInserters(id, output_cycle_plan, inserter_clocks, entity_registry);
    }));
}

export function windowTransferHistory(
    windows: ReadonlyMap<string, OpenRange[]>,
    entity_ids: ReadonlyMap<string, EntityId>,
    inserter_clocks: ReadonlyMap<string, InserterClock>,
    item_names: ReadonlyMap<string, ItemRef[]>,
): WindowTransferHistory {
    const ranges = new Map([...windows].map(([key, values]) => [entity_ids.get(key)!, values]));
    // Planned arms can share a combinator regardless of what they carry. A separate clock groups by item.
    const separate_items = new Map([...inserter_clocks.keys()].map(key => [key, item_names.get(key)]));
    return windowHistoryOf(ranges, separate_items);
}
