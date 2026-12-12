import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { Duration, OpenRange, TICKS_PER_SECOND } from "../../data-types";
import { fraction } from "../../data-types/fraction";
import type { GraphEdge } from "../../data-types/planner-graph";
import { amountVariance, Entity, handSizeFor } from "../../entities";
import { mainProductRateOf, traitsOf } from "../../entities/traits/traits-of";
import type { AlwaysOnReason } from "../enable-control-router";
import { exportedItemsOf, exportShortfallsOfRun } from "../export-delivery";
import { graphOf } from "../feasibility/assert-feasible";
import { CodedError, reasonOf } from "../maker-log";
import type { StockRecording } from "../machine-stock";
import { markMachineOutputShares, markPlannedWithFractionalSwings, plannedTerminalSwingCount, plannedWithFractionalSwings,
    setPlannedTerminalSwingCount, usesEqualOutputShares, usesMachineOutputShares } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";
import { targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import { alwaysEnabledInserters, byProductOnlyInserters, fuelOnlyInserters } from "../sequence/unplanned-inserter-clock";
import { withTickPurpose } from "../tick-ledger";
import { AS_BUILT_START_PHASES, runClockOnBuild, startShiftsOf, withExportedWiring } from "../trial";
import { cyclicUnion, outputArmsOf } from "./takt-window-room";
import { checkTaktWitnessLedger, type WitnessOutputAllowance } from "./takt-output-hands";
import { checkedClock, clockBeltOf, fractionalStartOf, fractionalSwingsOf, setFractionalStart, SIMULATION_BUDGET_TICKS } from "./unclocked-run";
import type { BlueprintGenerationResult, GenerateClockOptions, TrialRun, UnclockedRun } from "./unclocked-run";

const SETTLED_BINS = 40;

export interface WitnessSummary {
    terminal: readonly WitnessOutputAllowance[];
    settled_bins: number;
    start_shifts: readonly number[];
}

interface StockBoundary {
    machines: Record<string, {
        inputs: Record<string, number>;
        outputs: Record<string, number>;
        crafting_progress: number;
        bonus_progress: number;
    }>;
    hands: Record<string, { item: string; held: number }>;
}

/** A qualified output schedule and the compact reference data needed to plan its supply windows. */
export interface Witness {
    plan: UnclockedRun;
    options: GenerateClockOptions;
    result: BlueprintGenerationResult;
    terminal: ReadonlyMap<string, { effective: Uint8Array; ledger: WitnessOutputAllowance }>;
    feeds: ReadonlyMap<string, ReadonlySet<string>>;
    settled_boundaries: readonly [StockBoundary, StockBoundary, StockBoundary];
}

export function witnessRefusal(cause: string, fields: { inserter?: string; shift?: number } = {}): never {
    throw new CodedError(cause, reasonOf("takt_witness_unproved", { cause, ...fields }));
}

function pairedOutputs(plan: UnclockedRun, outputs: ReadonlySet<string>) {
    const { config, run } = plan;
    const period = run.duration.ticks;
    const registry = run.entity_registry;
    const target = targetItemOf(config.setpoint);
    const traits = traitsOf(config);
    const machines = new Set<string>();
    const arms = registry.getAll().filter(Entity.isInserter).filter(arm => outputs.has(arm.entity_id.id)).map(arm => {
        const machine = registry.getEntityById(arm.source.entity_id);
        if (machine === null || !Entity.isMachine(machine) || machines.has(machine.entity_id.id)
            || machine.outputs.some(output => output.item_name === target.item && amountVariance(output.ingredient) > 0)) {
            return witnessRefusal("Each target machine needs one output inserter and a fixed yield.");
        }
        machines.add(machine.entity_id.id);
        const hand = handSizeFor(arm, target.item);
        const { pickup: { ticks: pickup }, total: { ticks: swing } } = arm.animation;
        if (!Number.isSafeInteger(hand) || hand < 1 || !Number.isInteger(swing) || swing <= 1 || !Number.isInteger(pickup)) {
            return witnessRefusal("An output inserter has an unsupported hand size or swing.");
        }
        const rate = mainProductRateOf(traits, machine.entity_id.id);
        const recipeCapacity = Number(BigInt(rate.getNumerator) * BigInt(period)
            / (BigInt(rate.getDenominator) * BigInt(2 * TICKS_PER_SECOND.getNumerator) * BigInt(hand)));
        const animationCapacity = Math.floor(period / (2 * swing));
        return { inserter: arm.entity_id.id, hand, pickup, swing, capacity: Math.min(recipeCapacity, animationCapacity) };
    });
    if (arms.length === 0 || arms.length !== outputs.size || targetMachinesOf(target, registry).length !== machines.size) {
        return witnessRefusal("The build has no complete set of target output inserters.");
    }
    const hand = arms[0].hand;
    if (arms.some(arm => arm.hand !== hand)) return witnessRefusal("The output inserters have different hand sizes.");
    const rate = run.target_production_rate.machine_production_rate.amount_per_tick;
    const numerator = BigInt(rate.getNumerator) * BigInt(period);
    const expected = run.total_expected_output;
    if (!Number.isSafeInteger(expected) || expected <= 0) return witnessRefusal("The target does not give a positive whole item count.");
    const requested = rate.toDecimal() * period;
    // Legacy decimal setpoints can be the nearest double to a rational rate (for example, 960/11).
    const exact = numerator === BigInt(expected) * BigInt(rate.getDenominator) || (typeof config.setpoint.items_per_second === "number"
        && Math.abs(requested - expected) <= 4 * Number.EPSILON * expected);
    let remaining = expected / (2 * hand);
    if (!exact || !Number.isSafeInteger(remaining)) {
        return witnessRefusal("The target is not a whole number of full-hand pairs.");
    }

    // A stable sort preserves the build order for equal capacities.
    arms.sort((a, b) => a.capacity - b.capacity);
    const windows = new Map<string, OpenRange[]>();
    const ledger = arms.map(({ inserter, capacity, pickup, swing }, index): WitnessOutputAllowance => {
        const pairs = Math.min(capacity, Math.floor(remaining / (arms.length - index)));
        remaining -= pairs;
        const hands = 2 * pairs;
        if (hands <= 0) return witnessRefusal("An output inserter received no full-hand pair.", { inserter });
        const width = swing - 1;
        const ranges = cyclicUnion(Array.from({ length: hands }, (_, slot) => {
            const start = pickup + Math.floor(slot * period / hands) - (slot % 2 === 0 ? CIRCUIT_LATENCY_TICKS : 0);
            return { start, end: start + width - 1 };
        }), period).map(range => OpenRange.from(range.start, range.end));
        if (openingsOf(effectiveBits(ranges, period)).length !== hands) {
            return witnessRefusal("Output windows need a disabled tick between them.", { inserter });
        }
        windows.set(inserter, ranges);
        return { inserter, item: target.item, hands, items: hands * hand };
    });
    if (remaining !== 0) return witnessRefusal("The output inserters cannot carry all required hand pairs.");
    return { windows, ledger, machines };
}

function effectiveBits(ranges: readonly OpenRange[], period: number, offset = 0): Uint8Array {
    const bits = new Uint8Array(period);
    for (const range of ranges) {
        for (let tick = range.start_inclusive; tick <= range.end_inclusive; tick++) {
            const phase = (tick + CIRCUIT_LATENCY_TICKS + offset) % period;
            bits[phase < 0 ? phase + period : phase] = 1;
        }
    }
    return bits;
}

function openingsOf(bits: Uint8Array): number[] {
    const openings: number[] = [];
    for (let phase = 0; phase < bits.length; phase++) {
        if (bits[phase] && !bits[phase === 0 ? bits.length - 1 : phase - 1]) openings.push(phase);
    }
    return openings;
}

function upstreamItems(edges: readonly GraphEdge[], machines: ReadonlySet<string>): Map<string, Set<string>> {
    const incoming = new Map<string, GraphEdge[]>();
    for (const edge of edges) {
        if (edge.lands_in === null || edge.terminal !== null) continue;
        const links = incoming.get(edge.to) ?? [];
        links.push(edge);
        incoming.set(edge.to, links);
    }
    const feeds = new Map<string, Set<string>>();
    const visited = new Set(machines);
    const pending = [...machines];
    for (let index = 0; index < pending.length; index++) {
        for (const edge of incoming.get(pending[index]) ?? []) {
            if (edge.via === "inserter") {
                const items = feeds.get(edge.entity) ?? new Set<string>();
                items.add(edge.item);
                feeds.set(edge.entity, items);
            }
            for (const source of edge.from_ports) {
                if (visited.has(source)) continue;
                visited.add(source);
                pending.push(source);
            }
        }
    }
    return feeds;
}

function activeFeeds(stock: StockRecording, outputs: ReadonlySet<string>, auxiliary: ReadonlySet<string>,
    allowed: ReadonlyMap<string, ReadonlySet<string>>, shift?: number) {
    const feeds = new Map<string, Set<string>>();
    for (const arm of stock.inserters) {
        const id = arm.inserter_id;
        if (outputs.has(id) || auxiliary.has(id)) continue;
        const items = new Set<string>();
        arm.held_item.forEach((item, tick) => { if (arm.held[tick] > 0) items.add(item); });
        if (items.size === 0) continue;
        if ([...items].some(item => allowed.get(id)?.has(item) !== true)) {
            return witnessRefusal(`${id} moved an item outside the verified supply routes.`, { inserter: id, shift });
        }
        feeds.set(id, items);
    }
    return feeds;
}

function boundaryAt(stock: StockRecording, index: number): StockBoundary {
    const quantities = (series: Record<string, number[]>) =>
        Object.fromEntries(Object.entries(series).map(([item, values]) => [item, values[index]]));
    return {
        machines: Object.fromEntries(stock.machines.map(row => [row.machine_id, {
            inputs: quantities(row.inputs), outputs: quantities(row.outputs),
            crafting_progress: row.crafting_progress[index], bonus_progress: row.bonus_progress[index],
        }])),
        hands: Object.fromEntries(stock.inserters.map(arm => [arm.inserter_id, { item: arm.held_item[index], held: arm.held[index] }])),
    };
}

function withDeclaredOutputs(plan: UnclockedRun, ledger: readonly WitnessOutputAllowance[]): UnclockedRun {
    const run = plan.run;
    const byId = new Map(ledger.map(arm => [arm.inserter, arm]));
    const swing_counts = EntityTransferCountMap.fromEntries([...run.swing_counts].map(([id, transfer]) => {
        const arm = byId.get(id.id);
        if (arm === undefined) return [id, transfer];
        byId.delete(id.id);
        const count = fraction(arm.hands, run.recipe_lcm);
        return [id, { ...transfer, total_transfer_count: count, item_transfers: [{ item_name: arm.item, transfer_count: count }] }];
    }));
    if (byId.size !== 0) return witnessRefusal("The output plan has an incomplete hand ledger.");
    const output_cycle_plan = { ...run.output_cycle_plan, entity_transfer_map: swing_counts };
    if (usesMachineOutputShares(run.output_cycle_plan)) {
        markMachineOutputShares(output_cycle_plan, usesEqualOutputShares(run.output_cycle_plan));
    }
    if (plannedWithFractionalSwings(run.output_cycle_plan)) markPlannedWithFractionalSwings(output_cycle_plan);
    const fractionalStart = fractionalStartOf(run.output_cycle_plan);
    if (fractionalStart !== undefined) setFractionalStart(output_cycle_plan, fractionalStart);
    const count = plannedTerminalSwingCount(run.output_cycle_plan);
    if (count !== undefined) setPlannedTerminalSwingCount(output_cycle_plan, count);
    return { ...plan, run: { ...run, output_cycle_plan, swing_counts,
        serializable_transfer_plan: { ...EntityTransferCountMap.serialize(swing_counts), computed_lcm: run.computed_lcm } } };
}

export function outputWitnessClock(plan: UnclockedRun, options: GenerateClockOptions): Witness {
    const { config, run, logger } = plan;
    const { duration: { ticks: period, exact_ticks }, total_expected_output: expected, entity_registry: registry } = run;
    if (!Number.isSafeInteger(period) || period <= 0 || (exact_ticks !== undefined && exact_ticks.denominator !== 1)
        || (SETTLED_BINS + 2) * period >= SIMULATION_BUDGET_TICKS) {
        return witnessRefusal("The output clock needs a whole-tick cycle within the simulation budget.");
    }
    const outputs = outputArmsOf(config, registry);
    if ([...outputs].some(id => run.always_enabled_by_config.has(id))) {
        return witnessRefusal("A target output inserter is set to Always on.");
    }
    const { windows, ledger, machines } = pairedOutputs(plan, outputs);
    const own = withDeclaredOutputs(plan, ledger);
    const graph = graphOf(config);
    if (graph === null) return witnessRefusal("The build's supply routes could not be determined.");
    const upstream = upstreamItems(graph.graph.edges, machines);
    const auxiliary = new Set([...fuelOnlyInserters(registry), ...byProductOnlyInserters(registry), ...alwaysEnabledInserters(registry)]
        .map(arm => arm.entity_id.id));
    const exported = exportedItemsOf(registry, outputs);
    if (exported.some(item => item.filler_ids.some(id => !outputs.has(id) && !auxiliary.has(id)))) {
        return witnessRefusal("The build exports an item outside the verified output routes.");
    }
    const swings = fractionalSwingsOf(own.run.output_cycle_plan, exact_ticks);
    const recording = { ...swings, machine_stock: true, factorio_states: false,
        timeline_recording: { window_cycle_ticks: period, max_ticks: 0 } } as const;
    const audit = (stage: "planning" | "replay", replay: TrialRun, driven: Map<string, OpenRange[]>, firstCycle: number, cycles: number, shift = 0) => {
        if (replay.machine_stock === undefined || replay.clock_tick_at_start === undefined) {
            return witnessRefusal("The output replay has no stock or clock phase.", { shift });
        }
        const offset = (shift - replay.clock_tick_at_start - 1) % period;
        const openings = new Map(ledger.map(arm => {
            const ranges = driven.get(arm.inserter) ?? [];
            return [arm.inserter, openingsOf(effectiveBits(ranges, period, offset))];
        }));
        checkTaktWitnessLedger({ stage, period, firstCycle, cycles, recording: replay, ledger, openings });
        return replay.machine_stock;
    };

    const reference = withTickPurpose("planning", () => runClockOnBuild(own.config, windows, period, logger,
        { ...recording, stock_detail: "full", simulate_window_cycles: 4 }, run.inserter_clocks));
    if (reference.clock_tick_at_start === undefined || reference.clock_tick_at_start % period !== 0) {
        return witnessRefusal("The output reference is missing a whole-cycle stock boundary.");
    }
    const stock = audit("planning", reference, windows, 1, 2);
    const held = new Map(stock.inserters.map(arm => [arm.inserter_id, arm.held]));
    if (reference.stability_check.full_output_chests?.length || exportShortfallsOfRun(exported, held,
        { first_tick: period, bin_ticks: period, ticks: stock.ticks, count: 2, proven: false }).length > 0) {
        return witnessRefusal("The settled output did not reach the build's exports.");
    }
    const feeds = activeFeeds(stock, outputs, auxiliary, upstream);
    const left_open = new Map<string, AlwaysOnReason>([...feeds.keys()].filter(id => !run.always_enabled_by_config.has(id))
        .map(id => [id, { kind: "output-witness" }]));
    const settled_boundaries = [boundaryAt(stock, period - 1), boundaryAt(stock, 2 * period - 1), boundaryAt(stock, 3 * period - 1)] as const;
    const candidate: UnclockedRun = { ...own, run: { ...own.run, final_history: reference.transfer_history,
        recorded_duration: Duration.ofTicks(stock.ticks), state_transition_history: reference.serializable_state_transition_history,
        stability_check: { holds: true, actual_output_items: expected, expected_output_items: expected, used_lcm: run.recipe_lcm } } };
    const checkedOptions = { ...options, loop_windows: false as const, verify_as_built: true };
    const result = checkedClock(candidate, { windows, belt: clockBeltOf(config, registry, windows),
        lane_hand_room: new Map(), fuel_hand_room: new Map(), as_built_run: null }, windows, checkedOptions, { left_open });
    if (!result.stability_check.holds || result.stability_check.as_built?.holds !== true) {
        return witnessRefusal("The output clock did not hold in the as-built check.");
    }
    const final = new Map(Object.entries(result.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    if ([...feeds.keys()].some(id => final.has(id) || result.unplanned_inserter_clocks?.[id] !== undefined)) {
        return witnessRefusal("Export added enable windows to an open supply route.");
    }
    for (const [id, ranges] of windows) {
        const effective = effectiveBits(final.get(id) ?? [], period);
        if (!effectiveBits(ranges, period).every((bit, tick) => bit === effective[tick])) {
            return witnessRefusal("Export changed an output inserter's enable windows.", { inserter: id });
        }
    }
    for (const [id, planned] of run.inserter_clocks) {
        const exported = result.unplanned_inserter_clocks?.[id];
        if (exported?.kind !== planned.kind || exported.own_clock !== planned.own_clock) {
            return witnessRefusal("An auxiliary clock changed its enable rule during export.", { inserter: id });
        }
    }
    for (const id of run.always_enabled_by_config) {
        if (final.has(id) || result.unplanned_inserter_clocks?.[id] !== undefined) {
            return witnessRefusal("Export added a clock to an entity set to Always on.", { inserter: id });
        }
    }
    const clocked = new Map(Object.entries(result.unplanned_inserter_clocks ?? {}).map(([id, control]) => {
        const entity = plan.entity_ids.get(id);
        if (entity === undefined) return witnessRefusal("An exported clock has no corresponding inserter.", { inserter: id });
        return [id, { ...control, inserter_id: entity, window: OpenRange.from(control.window.start, control.window.end) }] as const;
    }));
    const built = withExportedWiring(config, result);
    const replayOf = (shift: number, cycles: number) => runClockOnBuild(built, final, period, logger,
        { ...recording, without_transitions: true, stock_detail: "loop-windows", main_clock_shift: shift, simulate_window_cycles: cycles }, clocked);
    withTickPurpose("long_run", () => {
        const replay = replayOf(0, SETTLED_BINS + 2);
        activeFeeds(audit("replay", replay, final, 1, SETTLED_BINS), outputs, auxiliary, feeds, 0);
    });
    const start_shifts = [0, ...startShiftsOf(period, null, AS_BUILT_START_PHASES)];
    for (const shift of start_shifts) {
        withTickPurpose("start_phase", () => {
            const first = runClockOnBuild(built, final, period, logger, { ...swings, main_clock_shift: shift,
                factorio_states: false, without_transitions: true }, clocked);
            if (!first.stability_check.holds || first.stability_check.actual_output_items !== expected) {
                return witnessRefusal("The output clock did not reach its exact target from a sampled start.", { shift });
            }
            const replay = replayOf(shift, 3);
            activeFeeds(audit("replay", replay, final, 1, 1, shift), outputs, auxiliary, feeds, shift);
        });
    }
    const terminal = new Map(ledger.map(arm => [arm.inserter, { effective: effectiveBits(final.get(arm.inserter)!, period), ledger: arm }]));
    return { plan: candidate, options: checkedOptions, terminal, feeds, settled_boundaries,
        result: { ...result, output_witness: { terminal: ledger, settled_bins: SETTLED_BINS, start_shifts } } };
}
