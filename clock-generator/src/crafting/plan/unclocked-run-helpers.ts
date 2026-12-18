import { planningPeriodOf } from '../../config/planning-period';
import { itemLabel } from '../../data/item-ref';
import { sameItem } from '../../data/item-ref';
import { compareRateToCapacity, rateText } from '../../config/setpoint-rate';
import { ratioOf, type Ratio } from '../../entities/traits/ratio';
import { SIMULATION_BUDGET_TICKS } from './clock-window-cycle-limit';
import { assertOutputTransferGenerationSupported } from '../../config/output-transfer-generation';
import assert from '../../common/assert';
import { corePrepare } from './core-check';
import type { Config } from '../../config';
import type { EnableControlOverrideConfig } from '../../config/schema';
import { ignoredLcmItemsOf } from '../planner/composition';
import { buildPlanOfConfig } from '../planner/plan-build';
import { assertLaneCapacity } from '../../config/lane-capacity-validator';
import { InserterClock, clockWindowsOverWindowCycle, fuelOnlyInserters, isByProductOnlyInserter, alwaysEnabledInserters } from '../sequence/unplanned-inserter-clock';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { OpenRange } from '../../data-types';
import { Entity, EntityId, handSizeFor, Inserter, Machine, ReadableEntityRegistry } from '../../entities';
import { Chest } from '../../entities/chest/chest';
import { TargetProductionRate } from '../target-production-rate';
import Fraction, { fraction } from '../../data-types/fraction';
import { mergedClockTicks } from '../blueprint';
import { EntityTransferCountMap, SerializableTransferPlan } from '../sequence/cycle/swing-counts';
import { returnedTargetRefusal, TargetItem, targetInsertersOf, targetMachinesOf } from '../sequence/cycle/target-ends';
import { mainProductRateOf, traitsOf } from '../../entities/traits/traits-of';
import type { InventoryTransferHistory } from '../sequence/inventory-transfer-history';
import { OutputCyclePlan, usesEqualOutputShares } from '../sequence/cycle/output-cycle';
import type { Logger } from '../../common/logger';
import { laneFactsOfConfig } from '../../entities/traits/build-traits';
import { everyInputLaneIsDeadEnd, withEveryLaneEnd } from '../../entities/traits/lane-ends';
import { beltPickupCalibrationOf } from '../../entities/inserter/metadata/inserter-spec';
import { SerializableClockWindows, fuelHandRoomTicks, subtickClockForWindowCycle } from '../clock';
import { withTickPurpose } from '../tick-ledger';
import { runClockOnBuild } from '../trial';
import { fractional_starts } from './unclocked-run-types';
import type { EntityEnableControlOverrideMap, FractionalSwings, FuelConsumptionView } from './unclocked-run-types';

/**
 * The crafting cycle as a run hands it out (`BuildRun`): the output machines and inserters as the config's entities, which
 * a planning answer of the core gives with no simulation context (core-result.ts `planningRunOf`)
 */
export interface RunOutputCycle {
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



/** The machines that make (or destroy) the target and the inserters that take it out, once the target is checked */
export function outputsOfBuild(config: Config, entity_registry: ReadableEntityRegistry): Omit<PlannedCycleOfEntities, "output_cycle_plan"> {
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
    if (output_machines.every(machine => machine.output.output_block === null)) {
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
export interface TransferPlan {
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
export function fuelConsumptionView(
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
export function cargoWindows(config: Config, registry: ReadableEntityRegistry, period: number): Map<string, OpenRange[]> {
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



export function serializeClockWindows(windows: Map<string, OpenRange[]>): SerializableClockWindows {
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
export function maxSwingsPossibleOf(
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
 * tests/game/mechanics/control-latency/), so its first stack comes a tick after the take, and the window read
 * off the run (`windowsFromHistory`) opens at the take. A hand from a machine or a chest, and a hand that waited at the
 * insertion limit (room made by the machine's craft, after the inserters of the tick), start their pickup in the tick
 * they are updated and are left as they are.
 */
/** Where a belt-fed inserter's pickup after a wait at its machine's output block is recorded from (see `RunOptions.pickup_start`) */
export type PickupStart = "take" | "entry";
