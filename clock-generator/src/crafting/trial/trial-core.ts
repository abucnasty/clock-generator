import { windowCycleTicks, type WindowCycle } from '../../common/subtick-window-cycle';
import assert from '../../common/assert';
import type { Config, EnableControlOverrideConfig, EnableControlRange } from '../../config';
import { clock_off_control, type ClockOffControl } from '../../config/outside-supply';
import { aContainerMayFill } from '../../config/used-up';
import { containerDeadlockRiskText } from '../explain/container-deadlock-risk';
import { InserterClock, ownWindowClocks, roundedByProductWindows, unplannedInserterClocks, unusedMachineClocks, windowsOfClock } from '../sequence/unplanned-inserter-clock';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import type { OpenRange } from '../../data-types';
import { mod } from '../../data-types/fraction';
import { EntityId } from '../../entities';
import type { Logger } from '../../common/logger';
import { sameItem, type ItemRef } from '../../data/item-ref';
import type { InserterHandSeries, StockRecording } from '../wake-ups/machine-stock';
import { judgeCounterSpan } from '../assessment';
import { rotateRanges, type SerializableClockWindows } from '../clock/clock';
import { withoutInternalTerminalSwingCount } from '../generate/output-swing-pass';
import { withOwnStabilityCheck } from '../plan/run-memo';
import { historiesAskedAtOnce } from '../plan/run-backend';
import { wholeCounterOf } from '../plan/clock-window-cycle-limit';
import { LCM_STABILITY_TOLERANCE, trial_wiring, withTrialWiring } from '../plan/unclocked-run-types';
import type { BlueprintGenerationResult, BuildRun, RunOptions, TrialConfig } from '../plan/unclocked-run-types';
import { alwaysEnabledByConfig, clockedByConfig, withInserterClocks } from '../plan/unclocked-run-helpers';
import { runBuild, seamOptionsOf, trialRunOf, type TrialRun } from '../plan/unclocked-run-build';
import { DeciderOrder, deciderBuildOrder, reversedDeciderOrder, shiftRangesForCircuitLatency, witnessDeciderBuildOrder, witnessDeciderOrderOn, type ClockSchedule } from '../installation';
import { deliveredPerSecondOfRun, ExportedProduct, ExportShortfall, exportShortfallsOfRun, exportedProductsOf, JudgedBins, type ProductRatesOfRun } from './export-delivery';
import { CIRCUIT_LATENCY_TICKS } from '../../common/rule-constants';

/**
 * Number of clock start offsets the as-built check tries. Depending on how the clock lines up with the
 * machines when it starts, a factory can settle into different steady states (seen in game: 64/32 instead of 96).
 */
export const AS_BUILT_START_PHASES = 12;

/** Start phases for the confirming check; failing phases can be a narrow band that the quick check skips */
export const FULL_CHECK_START_PHASES = 112;

/** A trial logs nothing but errors: it is one of many runs the generator makes of a clock */
export const quietLogger = (logger: Logger): Logger => ({ log: () => { }, warn: () => { }, error: logger.error.bind(logger), debug: () => { } });

export interface ClockTrialOptions extends RunOptions {
    /** Translate all predicates on the shared main counter; independent own clocks keep their phase. */
    main_clock_shift?: number;
}

let start_phase_proof = false;

/**
 * Runs a generation with the proof of every start phase on where `enabled` (GenerateClockOptions.prove_start_phases), as
 * CLOCK_PROOF_PHASES=1 turns it on: every check inside it, whatever options its caller made again, proves its start phases.
 * A generation inside one that has it on keeps it on. The generation has to be synchronous: the switch goes off when `run` returns.
 */
export function withStartPhaseProof<T>(enabled: boolean, run: () => T): T {
    if (!enabled || start_phase_proof) return run();
    start_phase_proof = true;
    try {
        return run();
    } finally {
        start_phase_proof = false;
    }
}

/** Whether the generation that is running asked for the proof of every start phase (withStartPhaseProof) */
export function startPhaseProofOn(): boolean {
    return start_phase_proof;
}

/** What a clock rounded down to whole ticks says of its windows, as plain data: a copy of its result, or a saved one, still says it */
export interface WindowsCutAway {
    /**
     * The ids of the inserters and drills whose windows were all cut away by the rounding; absent where there are none. Their
     * combinators never enable them. An empty list of windows alone does not say so.
     */
    readonly windows_cut_away?: readonly string[];
}

/** The ids of `WindowsCutAway` on the config that the runs of the clock are made on */
const cut_away_ids = Symbol("cutAwayIds");

type CutAwayConfig = Config & { readonly [cut_away_ids]?: ReadonlySet<string> };

/** The result of a clock on its rounded windows (`windowsRoundedTo`), which names the inserters and drills that have none left of those they had */
export function withRoundedWindows(result: BlueprintGenerationResult, clock_windows: SerializableClockWindows): BlueprintGenerationResult & WindowsCutAway {
    const cut_away = Object.entries(result.clock_windows).filter(([id, ranges]) => ranges.length > 0 && clock_windows[id].length === 0).map(([id]) => id);
    return { ...result, clock_windows, ...(cut_away.length > 0 && { windows_cut_away: cut_away }) };
}

/** The config of a clock's runs, which keep the inserters and drills off whose windows were all cut away */
export function withWindowsCutAway(config: Config, { windows_cut_away }: WindowsCutAway): Config {
    return windows_cut_away === undefined ? config : { ...config, [cut_away_ids]: new Set(windows_cut_away) } as CutAwayConfig;
}

export type ExportedWiringInput = Pick<BlueprintGenerationResult, "unused_machines"> & {
    schedule?: Pick<ClockSchedule, "inserter_combinators">;
    subtick?: { schedule?: Pick<ClockSchedule, "inserter_combinators"> };
};

export function withExportedWiring(config: Config, result: ExportedWiringInput & WindowsCutAway, rounded = false): Config {
    const schedule = (rounded ? result : result.subtick ?? result).schedule;
    if (schedule === undefined) return config;
    const wired = new Set(schedule.inserter_combinators.flatMap(decider =>
        decider.inserter_ids.map(id => EntityId.forInserter(id).id)));
    return withWindowsCutAway(withTrialWiring(config, () => wired, result.unused_machines), result);
}

/**
 * Runs a build on clock windows alone, as its blueprint runs it in the game: what has windows is enabled by them, a
 * tick of the circuit network later, a fuel inserter by its fuel clock, and everything else is always enabled (see
 * `buildAsBuiltConfig`). Such a run plans nothing and checks nothing of its own; `options` say what it records and
 * how long it runs. The clock starts from tick 0 and the machines from empty (`cold_start`), unless the options name a
 * start of their own (`keep_output_buffers`, `start_stock`). A run that judges the clock is filled first where the judged
 * start is the backpressure start (`seamOptionsOf` adds that fill); a run that makes or tries windows stays empty.
 */
export function runClockOnBuild(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle: WindowCycle,
    logger: Logger,
    options: ClockTrialOptions = {},
    /** Fuel clocks to run the fuel inserters on; without them the run makes its own from its plan */
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
): TrialRun {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") options = { ...options, exact_window_cycle: window_cycle };
    return trialRunOf(clockBuildRun(config, windows, window_cycle_ticks, logger, options, fuel_clocks));
}

/**
 * The config and options a run of `runClockOnBuild` enters the run seam with: its own steps before the
 * seam (`exact_window_cycle` where the window cycle is a ratio, `clockBuildInputs`, then `runBuild`'s start rule), composed of
 * the same functions. For a hook above the seam that asks another simulator for the run (run-backend.ts `copiesLossRun`).
 */
export function clockSeamInputs(config: Config, windows: Map<string, OpenRange[]>, window_cycle: WindowCycle, logger: Logger,
    options: ClockTrialOptions = {}, fuel_clocks?: ReadonlyMap<string, InserterClock>): [Config, RunOptions] {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    if (typeof window_cycle !== "number") options = { ...options, exact_window_cycle: window_cycle };
    const [as_built, entered] = clockBuildInputs(config, windows, window_cycle_ticks, logger, options, fuel_clocks);
    return [as_built, seamOptionsOf(as_built, entered)];
}

/** The run of `runClockOnBuild` before its projection into a trial: for what the trial leaves out */
export function clockBuildRun(
    config: Config,
    windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    options: ClockTrialOptions = {},
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
): BuildRun {
    return runBuild(...clockBuildInputs(config, windows, window_cycle_ticks, logger, options, fuel_clocks));
}

export function clockBuildInputs(
    configuration: Config,
    enable_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    options: ClockTrialOptions,
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
): [Config, RunOptions] {
    const { main_clock_shift = 0, ...run_options } = options;
    const named_start = run_options.keep_output_buffers === true || run_options.start_stock !== undefined;
    // a clock of whole ticks is counted by its own window cycle, also where the plan's is not whole (a clock rounded down)
    return [buildAsBuiltConfig(configuration, enable_windows, window_cycle_ticks, fuel_clocks, run_options.decider_order, main_clock_shift),
        { logger: quietLogger(logger), cold_start: !named_start, output_belt: true, without_output_lines: true, ...(Number.isInteger(window_cycle_ticks) && { window_cycle_ticks }), ...run_options }];
}

/** What a hand held of one item after each tick */
export function heldOfItem({ held, held_item }: Pick<InserterHandSeries, "held" | "held_item">, item: ItemRef): number[] {
    return held.map((items, tick) => items > 0 && sameItem(held_item[tick], item) ? items : 0);
}

/**
 * The products that fell short in a run's stock (`exportShortfallsOfRun`), each by what its fillers and takers held of its item.
 * The other hands are not read, and a stock from the core makes a series at its first read. With `wrap`, the last tick stands
 * before the first.
 */
export function exportShortfallsOfStock(exported: readonly ExportedProduct[], stock: StockRecording, bins: JudgedBins, wrap: boolean = false): ExportShortfall[] {
    return exported.flatMap(it => exportShortfallsOfRun([it], heldOfProduct(it, stock, wrap), bins));
}

/** What each product's belts got a second over the bins of a run's stock, of one copy (`deliveredPerSecondOfRun`) */
export function productRatesOfStock(exported: readonly ExportedProduct[], stock: StockRecording, bins: JudgedBins, wrap: boolean = false): ProductRatesOfRun {
    return exported.map(it => ({ item: it.item, delivered_per_second: deliveredPerSecondOfRun(it, heldOfProduct(it, stock, wrap), bins) }));
}

/** What the fillers and takers of a product held of its item after each tick, by inserter id */
function heldOfProduct(it: ExportedProduct, stock: StockRecording, wrap: boolean): Map<string, number[]> {
    return new Map(stock.inserters.filter(arm => it.filler_ids.includes(arm.inserter_id) || it.taker_ids.includes(arm.inserter_id)).map(arm => {
        const held = it.mixed_ids.has(arm.inserter_id) ? heldOfItem(arm, it.item) : arm.held;
        return [arm.inserter_id, wrap ? [held[stock.ticks - 1], ...held] : held];
    }));
}

/**
 * A first check of a clock: under whole-counter checks (`wholeCounterOf`) a clock of a p/q-tick
 * window cycle runs the whole counter its exported blueprint repeats (p ticks, q window cycles) and is judged on its total, its
 * clocks running on through the warm-up as in the game (`counter_runs_through`); any other clock, and one whose
 * counter one run cannot hold, runs one window cycle (`runClockOnBuild`), as before.
 */
export function firstClockSpan(
    config: Config, windows: Map<string, OpenRange[]>, window_cycle_ticks: number, logger: Logger, options: ClockTrialOptions = {},
): TrialRun {
    const repeat = wholeCounterOf(window_cycle_ticks, options.exact_window_cycle);
    if (repeat === null) return runClockOnBuild(config, windows, window_cycle_ticks, logger, options);
    const run = runClockOnBuild(config, windows, window_cycle_ticks, logger,
        { ...options, simulate_window_cycles: repeat.scale, observation_ticks: repeat.window_cycle_ticks, counter_runs_through: true, machine_stock: true, stock_detail: "hands" });
    if (run.stability_check.fluid_balance !== undefined) return run;
    const measured = run.stability_check.actual_output_items;
    const judged = judgeCounterSpan(measured, run.stability_check.expected_output_items, repeat, LCM_STABILITY_TOLERANCE);
    const stock = run.machine_stock!;
    const exported = exportedProductsOf(config, createEntityRegistryFromConfig(config));
    const shortfalls = exportShortfallsOfStock(exported, stock,
        { first_tick: 0, bin_ticks: repeat.window_cycle_ticks, ticks: stock.ticks, count: 1, proven: false });
    // This is an observed physical-counter span. Recurrence remains the independent long-run check's judgment.
    const { repeat_window_cycles: _window_cycles, repeat_output_items: _items, export_shortfalls: _shortfalls, container_deadlock_risk: _silo, ...measurement } = run.stability_check;
    const holds = judged.holds && shortfalls.length === 0, container_deadlock_risk = holds && aContainerMayFill(config);
    const stability_check = { ...measurement,
        // judged anew from the counter's items, so the fact of the build that no run shows is asked again (core-result.ts)
        holds: holds && !container_deadlock_risk,
        ...(container_deadlock_risk && { container_deadlock_risk: containerDeadlockRiskText(config) }),
        actual_output_items: judged.output_items_per_window_cycle,
        observation_span: judged.observation_span,
        ...(shortfalls.length > 0 && { export_shortfalls: shortfalls }),
    };
    // the copy keeps the run's history getters: an unread history is asked only when a caller reads it; where the config's
    // histories are asked at once (`historiesAskedAtOnce`), the copy reads them now, as every copy did before
    return historiesAskedAtOnce(config) ? { ...run, stability_check } : withOwnStabilityCheck(run, stability_check);
}

/**
 * Rewrites the config so every inserter and drill is controlled the way the generated blueprint
 * controls it in game: entities with a decider window get a CLOCKED window shifted by the circuit latency,
 * one whose windows were all cut away by the rounding is off, and everything else is left unwired (ALWAYS).
 * The resolved controls carry the wiring into the run and its memo keys.
 * Internal pure composition seam; not part of the package/browser exports.
 */
export function buildAsBuiltConfig(
    { [trial_wiring]: wiring, [cut_away_ids]: cut_away, ...config }: TrialConfig & CutAwayConfig,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    /** Fuel clocks to run the fuel inserters on; without them the run makes its own from its plan */
    fuel_clocks?: ReadonlyMap<string, InserterClock>,
    /** In what order the clock's window deciders are built: as the blueprint has them by default */
    decider_order: DeciderOrder = "built",
    /** Applied to the clock's counter and the counters of the user's windows, before circuit latency; installation order stays canonical. */
    main_clock_shift: number = 0,
): Config {
    const windows = new Map<string, EnableControlRange[]>();
    const entity_registry = createEntityRegistryFromConfig(config);
    // the inserters of unused machines, from the clock's export or its plan, else from the clocks it is replayed with
    const unused = new Map([...unusedMachineClocks(config, wiring?.unused ?? [], window_cycle_ticks),
        ...Array.from(fuel_clocks ?? []).filter(([, { kind }]) => kind === "off")]);
    // the off inserters take no place in the stagger; those in windows of the user's keep theirs, as the plan has them
    const not_clocked = new Set([...alwaysEnabledByConfig(config), ...Array.from(unused).filter(([, { kind }]) => kind === "off").map(([key]) => key)]);
    // inserters outside the plan swing on clocks that do not come from the windows of the plan
    const inserter_clocks = new Map([...unplannedInserterClocks(entity_registry, window_cycle_ticks, undefined, undefined, not_clocked, clockedByConfig(config)),
        ...unused, ...ownWindowClocks(config, window_cycle_ticks)]);
    const clocked = withInserterClocks(decider_windows, inserter_clocks, window_cycle_ticks);
    // a clock rounded down to whole ticks keeps the by-product windows it lists, which one made for the whole ticks may not have
    const isListed = (key: string, windows: readonly OpenRange[] = []) => {
        const listed = decider_windows.get(key);
        return listed?.length === windows.length && listed.every((range, index) => range.start_inclusive === windows[index].start_inclusive
            && range.end_inclusive === windows[index].end_inclusive);
    };
    if (Number.isInteger(window_cycle_ticks) && Array.from(inserter_clocks).some(([key, { kind }]) => kind === "by-product" && decider_windows.has(key) && !isListed(key, clocked.get(key)))) {
        for (const [key, windows] of roundedByProductWindows(entity_registry, window_cycle_ticks, not_clocked, clockedByConfig(config))) {
            if (isListed(key, windows)) clocked.set(key, [...windows]);
        }
    }
    const wired = wiring?.resolve(clocked, inserter_clocks);
    assert(Number.isFinite(main_clock_shift), "The main clock shift must be finite");
    // a shift inside the window cycle is used as it is: adding and taking the window cycle again makes float noise on a fractional window cycle
    // (209 becomes 209.00000000000003), which drops the first tick of a rotated window
    const shift = main_clock_shift >= 0 && main_clock_shift < window_cycle_ticks ? main_clock_shift : mod(main_clock_shift, window_cycle_ticks);
    for (const [key, ranges] of clocked) {
        const shifted = shift === 0 ? ranges : rotateRanges(ranges, shift, window_cycle_ticks);
        windows.set(key, shiftRangesForCircuitLatency(shifted, window_cycle_ticks));
    }
    // the order in which the entities are wired to the blueprint's deciders, which decides which of two windows that open together goes first
    const settled = new Map(Array.from(inserter_clocks, ([key, clock]) => [key, (clock.own_clock ? fuel_clocks?.get(key) : undefined) ?? clock] as const));
    // an inserter that is not wired has no decider, and it does not stand for a wired one with the same windows
    const with_decider = wired === undefined ? clocked : new Map(Array.from(clocked).filter(([key]) => !key.startsWith("inserter:") || wired.has(key)));
    const built = witnessDeciderOrderOn() ? witnessDeciderBuildOrder(with_decider, entity_registry) : deciderBuildOrder(with_decider, entity_registry, settled);
    const decider_build_order = decider_order === "reversed" ? reversedDeciderOrder(built) : built;

    const asBuiltControl = (entity_key: string): EnableControlOverrideConfig => {
        // the core never enables an inserter or a drill on a clock with no window
        const off: ClockOffControl = { mode: "CLOCKED", ranges: [], window_cycle_ticks, decider_build_order: decider_build_order.get(entity_key), [clock_off_control]: true };
        if (unused.get(entity_key)?.kind === "off") {
            return off;
        }
        if (entity_key.startsWith("inserter:") && wired !== undefined && !wired.has(entity_key)) {
            return { mode: "ALWAYS" };
        }
        // its combinator is there and never enables it
        if (cut_away?.has(entity_key)) {
            return off;
        }
        const own = inserter_clocks.get(entity_key);
        if (own?.own_clock && own.kind === "own-windows") {
            // its counter stands where the clock's does: the blueprint takes both off one count, and both come by the circuit network
            const place = Math.floor((window_cycle_ticks - shift) % window_cycle_ticks);
            const moved = rotateRanges([...windowsOfClock(own)], own.modulus - place % own.modulus + CIRCUIT_LATENCY_TICKS, own.modulus);
            return { mode: "CLOCKED", ranges: moved.map(window => ({ start: window.start_inclusive, end: window.end_inclusive })),
                window_cycle_ticks: own.modulus, decider_build_order: decider_build_order.get(entity_key), latency_ticks: CIRCUIT_LATENCY_TICKS };
        }
        // a fuel inserter is on a clock of its own, which the run makes for it from the plan like the blueprint does
        if (own?.own_clock) {
            const own_clock = fuel_clocks?.get(entity_key);
            return own_clock === undefined ? { mode: "AUTO" } : {
                mode: "CLOCKED",
                ranges: windowsOfClock(own_clock).map(window => ({ start: window.start_inclusive, end: window.end_inclusive })),
                window_cycle_ticks: own_clock.modulus,
                decider_build_order: decider_build_order.get(entity_key),
            };
        }
        const ranges = windows.get(entity_key);
        if (ranges && ranges.length > 0) {
            // moved by the latency: the clock's start leaves as many ticks dark (a fuel clock of its own, above, is moved
            // by none, so nothing of its start is dark)
            return { mode: "CLOCKED", ranges, window_cycle_ticks, decider_build_order: decider_build_order.get(entity_key),
                latency_ticks: CIRCUIT_LATENCY_TICKS };
        }
        return { mode: "ALWAYS" };
    };

    const overrides = withoutInternalTerminalSwingCount(config.overrides);
    return {
        ...config,
        ...(overrides === config.overrides ? {} : { overrides }),
        inserters: config.inserters.map((inserter, index) => ({
            ...inserter,
            overrides: {
                ...inserter.overrides,
                enable_control: asBuiltControl(EntityId.forInserter(inserter.id ?? index + 1).id),
            },
        })),
        drills: config.drills === undefined ? undefined : {
            ...config.drills,
            configs: config.drills.configs.map(drill => ({
                ...drill,
                overrides: {
                    ...drill.overrides,
                    enable_control: asBuiltControl(EntityId.forDrill(drill.id).id),
                },
            })),
        },
    };
}

/**
 * Where each inserter and drill stands in the order in which a run of the clock's windows on `config` wires them to their
 * deciders (`buildAsBuiltConfig`), by entity key; an entity with no decider is left out
 */
export function deciderBuildOrderOf(config: Config, windows: Map<string, OpenRange[]>, window_cycle_ticks: number): Record<string, number> {
    const built = buildAsBuiltConfig(config, windows, window_cycle_ticks);
    const placeOf = (control: EnableControlOverrideConfig | undefined) => control !== undefined && "decider_build_order" in control ? control.decider_build_order : undefined;
    const order: Record<string, number> = {};
    built.inserters.forEach((inserter, index) => {
        const place = placeOf(inserter.overrides?.enable_control);
        if (place !== undefined) order[EntityId.forInserter(inserter.id ?? index + 1).id] = place;
    });
    for (const drill of built.drills?.configs ?? []) {
        const place = placeOf(drill.overrides?.enable_control);
        if (place !== undefined) order[EntityId.forDrill(drill.id).id] = place;
    }
    return order;
}
