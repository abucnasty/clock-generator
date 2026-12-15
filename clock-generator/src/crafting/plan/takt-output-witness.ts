import { itemLabel } from "../../data/item-ref";
import { compareItems, ItemMap, ItemSet, sameItem, type ItemRef } from "../../data/item-ref";
import type { Config } from "../../config/schema";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { Duration, OpenRange, TICKS_PER_SECOND } from "../../data-types";
import { fraction } from "../../data-types/fraction";
import type { SerializableMachineFacts } from "../../data-types/machine-facts";
import type { GraphEdge, PlannerGraph } from "../../data-types/planner-graph";
import { amountVariance, Entity, handSizeFor } from "../../entities";
import { mainProductRateOf, traitsOf } from "../../entities/traits/traits-of";
import type { AlwaysOnReason } from "../enable-control-router";
import { exportedItemsOf, exportShortfallsOfRun } from "../export-delivery";
import { graphOf } from "../feasibility/assert-feasible";
import { CodedError, reasonOf } from "../maker-log";
import { stockSeriesOf, type InserterHandSeries, type ItemStockSeries, type MachineStockSeries, type StockRecording } from "../machine-stock";
import { inserterEnds } from "../inserter-counters";
import { wakeUpsOfStock } from "../wake-ups";
import {
    coverWitnessMasks, directWitnessMask, encodeWitnessGate, expandWitnessFlags, mixedWitnessMask, mixedWitnessWidth,
    nextWitnessWidth, phaseOf, producerWitnessBus, terminalWitnessBus, widenDirectWitnessMask,
    witnessWindows, type DirectWitnessMask, type WitnessBus,
} from "./witness-feed-gates";
import { markMachineOutputShares, markPlannedWithFractionalSwings, plannedTerminalSwingCount, plannedWithFractionalSwings,
    setPlannedTerminalSwingCount, usesEqualOutputShares, usesMachineOutputShares } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";
import { outputArmsOf, targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import { alwaysEnabledInserters, byProductOnlyInserters, fuelOnlyInserters } from "../sequence/unplanned-inserter-clock";
import { withTickPurpose } from "../tick-ledger";
import { AS_BUILT_START_PHASES, runClockOnBuild, startShiftsOf, withExportedWiring, type ClockTrialOptions } from "../trial";
import { cyclicUnion } from "./takt-window-room";
import { checkTaktWitnessLedger, type WitnessOutputAllowance } from "./takt-output-hands";
import { checkedClock, clockBeltOf, fractionalStartOf, fractionalSwingsOf, setFractionalStart, SIMULATION_BUDGET_TICKS } from "./unclocked-run";
import type { BlueprintGenerationResult, GenerateClockOptions, ItemQuantity, MachineStartStock, TrialRun, UnclockedRun } from "./unclocked-run";

const SETTLED_BINS = 40;
const SETTLED_MARGIN_BINS = 12;
const DRAINED_WARMUP_BINS = 2;
const DRAINED_SETTLED_BINS = 12;

export function witnessHorizons(period: number) {
    const bins = (limit: number) => Math.max(4, Math.min(limit, Math.ceil(120_000 / period)));
    return { settledBins: bins(SETTLED_BINS), marginBins: bins(SETTLED_MARGIN_BINS), drainedSettledBins: bins(DRAINED_SETTLED_BINS) };
}

export interface WitnessSummary {
    terminal: readonly WitnessOutputAllowance[];
    settled_bins: number;
    start_shifts: readonly number[];
    feed_gates?: { wake_ups_per_minute: number; reference_wake_ups_per_minute: number };
}

interface StockBoundary {
    machines: Record<string, {
        inputs: ItemQuantity[];
        outputs: ItemQuantity[];
        crafting_progress: number;
        bonus_progress: number;
    }>;
    hands: Record<string, { item: ItemRef | null; held: number }>;
}

/** A reference output schedule and the data needed to qualify its supply windows or output-only fallback. */
export interface Witness {
    plan: UnclockedRun;
    options: GenerateClockOptions;
    output_witness: WitnessSummary;
    qualifyOutputOnly: () => BlueprintGenerationResult;
    terminal: ReadonlyMap<string, { effective: Uint8Array; ledger: WitnessOutputAllowance }>;
    feeds: ReadonlyMap<string, ItemSet>;
    settled_boundaries: readonly [StockBoundary, StockBoundary, StockBoundary];
    compiled?: BlueprintGenerationResult;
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
            || machine.outputs.some(output => sameItem(output.item_name, target.item) && amountVariance(output.ingredient) > 0)) {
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

function upstreamItems(edges: readonly GraphEdge[], machines: ReadonlySet<string>): Map<string, ItemSet> {
    const incoming = new Map<string, GraphEdge[]>();
    for (const edge of edges) {
        if (edge.lands_in === null || edge.terminal !== null) continue;
        const links = incoming.get(edge.to) ?? [];
        links.push(edge);
        incoming.set(edge.to, links);
    }
    const feeds = new Map<string, ItemSet>();
    const visited = new Set(machines);
    const pending = [...machines];
    for (let index = 0; index < pending.length; index++) {
        for (const edge of incoming.get(pending[index]) ?? []) {
            if (edge.via === "inserter") {
                const items = feeds.get(edge.entity) ?? new ItemSet();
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
    allowed: Witness["feeds"], shift?: number) {
    const feeds = new Map<string, ItemSet>();
    for (const arm of stock.inserters) {
        const id = arm.inserter_id;
        if (outputs.has(id) || auxiliary.has(id)) continue;
        const items = new ItemSet();
        arm.held_item.forEach((item, tick) => { if (item !== null && arm.held[tick] > 0) items.add(item); });
        if (items.size === 0) continue;
        if ([...items].some(item => allowed.get(id)?.has(item) !== true)) {
            return witnessRefusal(`${id} moved an item outside the verified supply routes.`, { inserter: id, shift });
        }
        feeds.set(id, items);
    }
    return feeds;
}

function boundaryAt(stock: StockRecording, index: number): StockBoundary {
    const quantities = (rows: readonly ItemStockSeries[]): ItemQuantity[] =>
        rows.map(({ item, series }) => ({ item, quantity: series[index] }));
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
    const { settledBins } = witnessHorizons(period);
    if (!Number.isSafeInteger(period) || period <= 0 || (exact_ticks !== undefined && exact_ticks.denominator !== 1)
        || (settledBins + 2) * period >= SIMULATION_BUDGET_TICKS) {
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
    const swings = fractionalSwingsOf(own.run.output_cycle_plan);
    const recording = { ...swings, machine_stock: true, factorio_states: false, without_output_lines: true,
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

    let reference: TrialRun | undefined = withTickPurpose("planning", () => runClockOnBuild(own.config, windows, period, logger,
        { ...recording, stock_detail: "full", align_fill: true, record_timetable: run.inserter_clocks.size === 0,
            timetable_span_only: true, simulate_window_cycles: 4 }, run.inserter_clocks));
    if (reference.clock_tick_at_start === undefined || reference.clock_tick_at_start % period !== 0) {
        return witnessRefusal("The output reference is missing a whole-cycle stock boundary.");
    }
    const { feeds, settled_boundaries, recorded_ticks } = (() => {
        const stock = audit("planning", reference, windows, 1, 2);
        const held = new Map(stock.inserters.map(arm => [arm.inserter_id, arm.held]));
        if (reference.stability_check.full_output_chests?.length || exportShortfallsOfRun(exported, held,
            { first_tick: period, bin_ticks: period, ticks: stock.ticks, count: 2, proven: false }).length > 0) {
            return witnessRefusal("The settled output did not reach the build's exports.");
        }
        return {
            feeds: activeFeeds(stock, outputs, auxiliary, upstream),
            settled_boundaries: [boundaryAt(stock, period - 1), boundaryAt(stock, 2 * period - 1), boundaryAt(stock, 3 * period - 1)] as const,
            recorded_ticks: stock.ticks,
        };
    })();
    const left_open = new Map<string, AlwaysOnReason>([...feeds.keys()].filter(id => !run.always_enabled_by_config.has(id))
        .map(id => [id, { kind: "output-witness" }]));
    const candidate: UnclockedRun = { ...own, run: { ...own.run, final_history: reference.transfer_history,
        recorded_duration: Duration.ofTicks(recorded_ticks), state_transition_history: reference.serializable_state_transition_history,
        stability_check: { holds: true, actual_output_items: expected, expected_output_items: expected, used_lcm: run.recipe_lcm } } };
    const checkedOptions = { ...options, loop_windows: false as const, verify_as_built: true };
    const start_shifts = [0, ...startShiftsOf(period, null, AS_BUILT_START_PHASES)];
    const output_witness = { terminal: ledger, settled_bins: settledBins, start_shifts };
    const qualifyOutputOnly = () => {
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
            { ...recording, without_transitions: true, record_histories: false, align_fill: true, stock_detail: "hand-items", main_clock_shift: shift, simulate_window_cycles: cycles }, clocked);
        withTickPurpose("long_run", () => {
            const replay = replayOf(0, settledBins + 2);
            activeFeeds(audit("replay", replay, final, 1, settledBins), outputs, auxiliary, feeds, 0);
        });
        for (const shift of start_shifts) {
            withTickPurpose("start_phase", () => {
                const first = runClockOnBuild(built, final, period, logger, { ...swings, main_clock_shift: shift,
                    factorio_states: false, without_transitions: true, record_histories: false, align_fill: true }, clocked);
                if (!first.stability_check.holds || first.stability_check.actual_output_items !== expected) {
                    return witnessRefusal("The output clock did not reach its exact target from a sampled start.", { shift });
                }
                const replay = replayOf(shift, 3);
                activeFeeds(audit("replay", replay, final, 1, 1, shift), outputs, auxiliary, feeds, shift);
            });
        }
        return { ...result, output_witness };
    };
    const terminal = new Map(ledger.map(arm => [arm.inserter, { effective: effectiveBits(windows.get(arm.inserter)!, period), ledger: arm }]));
    const witness: Witness = { plan: candidate, options: checkedOptions, terminal, feeds, settled_boundaries, output_witness, qualifyOutputOnly };
    if (run.inserter_clocks.size !== 0 || period < 4) return witness;
    const supply = prepareSupplyInputs(witness, graph.graph, reference);
    reference = undefined;
    if (supply === null) return witness;
    return { ...witness, compiled: compileSupplyWindows(witness, supply, windows, (replay, driven, cycles, shift, firstCycle = 1) => {
        activeFeeds(audit("replay", replay, driven, firstCycle, cycles, shift), outputs, auxiliary, feeds, shift);
    }) };
}

interface FeedDraft {
    arm: string;
    sink: string;
    bus: WitnessBus;
    protectedTicks: ReadonlySet<number>;
    peer?: string;
    kind: FeedShape;
}

type FeedShape =
    | { direct: DirectWitnessMask }
    | { openings: readonly number[]; width: number; fullDuty: number; swing: number; peer: string };

export function settledGrid(run: TrialRun, master: string, period: number) {
    const stock = run.machine_stock;
    if (stock === undefined) return null;
    if (run.timetable === undefined) {
        if (run.every_clock_runs_through !== true || run.clock_tick_at_start === undefined) return null;
        const phase = phaseOf(run.clock_tick_at_start + 1, period);
        return { stock, zero: 0, first: period - phase };
    }
    const table = run.timetable.find(row => row.inserter_id === master);
    if (table === undefined || table.error !== null || table.window_cycle_ticks !== period) return null;
    const zero = table.last_tick + 1 - stock.ticks;
    const phase = table.positionAt(zero);
    if (phase < 0) return null;
    return { stock, zero, first: period - phase };
}

function nativeMatches(run: TrialRun, masks: ReadonlyMap<string, Uint8Array>, master: string, period: number, shift = 0) {
    const grid = settledGrid(run, master, period);
    if (grid === null || grid.first + 2 * period > grid.stock.ticks) return false;
    return [...masks].every(([arm, bits]) => {
        const table = run.timetable?.find(row => row.inserter_id === arm);
        if (table === undefined || table.error !== null) return false;
        for (let i = 0; i < 2 * period; i++) {
            const tick = grid.zero + grid.first + i;
            if (table.positionAt(tick) !== i % period || table.open(tick) !== Boolean(bits[phaseOf(i - shift, period)])) return false;
        }
        return true;
    });
}

function handEvidence(arm: InserterHandSeries, first: number, period: number) {
    const ticks = new Set<number>();
    const bins = [new ItemMap<{ picked: number; landed: number }>(), new ItemMap<{ picked: number; landed: number }>()];
    for (let i = 0; i < 2 * period; i++) {
        const index = first + i;
        const change = arm.held[index] - arm.held[index - 1];
        if (change === 0) continue;
        const item = arm.held_item[change > 0 ? index : index - 1];
        if (item === null) continue;
        const bin = bins[Math.floor(i / period)];
        const counts = bin.get(item) ?? { picked: 0, landed: 0 };
        if (change > 0) {
            counts.picked += change;
            ticks.add(i % period);
            ticks.add(phaseOf(i - 1, period));
        } else counts.landed -= change;
        bin.set(item, counts);
    }
    return { ticks, bins };
}

function unblockedTicks(ownTicks: ReadonlySet<number>, machine: SerializableMachineFacts, stock: MachineStockSeries,
    first: number, period: number): Set<number> | null {
    const outputs = machine.outputs?.filter(output => output.output_block_size !== null)
        .map(output => ({ block: output.output_block_size!, series: stockSeriesOf(stock.outputs, output.item_name) })) ?? [];
    if (outputs.length === 0 || outputs.some(output => output.series === undefined)) return null;
    const ticks = new Set(ownTicks);
    for (let i = 0; i < 2 * period; i++) {
        if (outputs.every(output => output.series![first + i] < output.block)) ticks.add(i % period);
    }
    return ticks;
}

function draftFeeds(witness: Witness, graph: PlannerGraph, reference: TrialRun,
    grid: NonNullable<ReturnType<typeof settledGrid>>, terminalBuses: ReadonlyMap<string, WitnessBus>,
    period: number): FeedDraft[] {
    const registry = witness.plan.run.entity_registry;
    const terminals = new Map([...witness.terminal].map(([id, target]) => {
        const arm = registry.getEntityByIdOrThrow(witness.plan.entity_ids.get(id)!);
        if (!Entity.isInserter(arm)) throw new Error("Expected a witnessed inserter.");
        return [arm.source.entity_id.id, target] as const;
    }));
    const cyclic = new Set(graph.components.flatMap(component => component.members));
    const evidence = new Map(grid.stock.inserters.map(arm =>
        [arm.inserter_id, handEvidence(arm, grid.first, period)]));
    const routes = graph.edges.filter(edge => edge.via === "inserter" && edge.lands_in !== null && edge.terminal === null);
    const facts = new Map(reference.machine_facts.map(row => [row.entity_id, row.facts]));
    const stockByMachine = new Map(grid.stock.machines.map(row => [row.machine_id, row]));
    return registry.getAll().filter(Entity.isInserter).flatMap<FeedDraft>(arm => {
        const id = arm.entity_id.id;
        const items = witness.feeds.get(id);
        const sink = arm.sink.entity_id.id;
        if (items === undefined || witness.plan.run.always_enabled_by_config.has(id) || cyclic.has(sink) || cyclic.has(arm.source.entity_id.id)) return [];
        const incoming = routes.filter(edge => edge.entity === id && items.has(edge.item));
        if (incoming.some(edge => edge.to !== sink || edge.from_ports.some(port => cyclic.has(port)))
            || [...items].some(item => incoming.filter(edge => sameItem(edge.item, item)).length !== 1)) return [];
        const own = evidence.get(id);
        const machine = facts.get(sink);
        const stock = stockByMachine.get(sink);
        if (own === undefined || machine === undefined || stock === undefined || own.ticks.size === 0) return [];
        const terminal = terminals.get(sink);
        let bus: WitnessBus | null | undefined;
        if (terminal === undefined) {
            // Reconcile the ingredient demand with all observed suppliers to this machine, including split hands.
            const amounts = [...items].flatMap(item => {
                const suppliers = routes.filter(edge => edge.to === sink && sameItem(edge.item, item));
                const hand = handSizeFor(arm, item);
                const ingredient = machine.inputs.find(input => sameItem(input.item_name, item));
                const inventory = stockSeriesOf(stock.inputs, item);
                if (ingredient === undefined || inventory === undefined || suppliers.some(edge => edge.hand !== hand)) return [NaN];
                return [0, 1].map(bin => {
                    const before = grid.first + bin * period - 1;
                    const after = before + period;
                    const crafts = stock.crafts_started[after] - stock.crafts_started[before];
                    const demand = crafts * ingredient.amount_per_craft + inventory[after] - inventory[before];
                    const landed = suppliers.reduce((sum, edge) => {
                        const counts = evidence.get(edge.entity)?.bins[bin].get(item);
                        return counts === undefined || counts.picked !== counts.landed ? NaN : sum + counts.landed;
                    }, 0);
                    return demand === landed ? demand / hand : NaN;
                });
            });
            bus = producerWitnessBus(period, amounts);
        } else bus = terminalBuses.get(terminal.ledger.inserter);
        if (bus == null) return [];
        const source = registry.getEntityById(arm.source.entity_id);
        const handSizes = [...items].map(item => handSizeFor(arm, item)).sort((a, b) => a - b);
        if (terminal === undefined) {
            const ticks = unblockedTicks(own.ticks, machine, stock, grid.first, period) ?? own.ticks;
            const peer = JSON.stringify([machine.recipe, bus, arm.animation.total.ticks, arm.animation.pickup.ticks, handSizes]);
            return [{ arm: id, sink, bus, peer, protectedTicks: ticks, kind: { direct: directWitnessMask(ticks, bus) } }];
        }
        if (source !== null && Entity.isBelt(source) && items.size > 1) {
            const ticks = unblockedTicks(own.ticks, machine, stock, grid.first, period);
            if (ticks === null) return [];
            const openings = openingsOf(terminal.effective);
            const fullDuty = Math.max(...openings.map((opening, i) => (openings[i + 1] ?? openings[0] + period) - opening - 2));
            const width = mixedWitnessWidth(openings, ticks, period);
            const swing = arm.animation.total.ticks;
            const peer = JSON.stringify([machine.recipe, swing, arm.animation.pickup.ticks, handSizes]);
            return [{ arm: id, sink, bus, protectedTicks: ticks, kind: { openings, width, fullDuty, swing, peer } }];
        }
        return [{ arm: id, sink, bus, protectedTicks: own.ticks, kind: { direct: directWitnessMask(own.ticks, bus) } }];
    });
}

function draftMask(draft: FeedDraft, period: number) {
    const { kind, bus } = draft;
    return "direct" in kind ? expandWitnessFlags(kind.direct.flags, bus, period) : mixedWitnessMask(kind.openings, kind.width, period);
}

interface IntermediateInput {
    sink: string;
    item: ItemRef;
    producers: ReadonlySet<string>;
}

function terminalSupplyOf(witness: Witness) {
    const registry = witness.plan.run.entity_registry;
    const inserters = registry.getAll().filter(Entity.isInserter);
    const terminalMachines = new Set(inserters.filter(arm => witness.terminal.has(arm.entity_id.id))
        .map(arm => arm.source.entity_id.id));
    const intermediateMachines = new Set<string>();
    const terminalInputs = new Map<string, ItemMap<IntermediateInput & { producers: Set<string> }>>();
    const pairsAt = (sink: string) => {
        const pairs = terminalInputs.get(sink) ?? new ItemMap<IntermediateInput & { producers: Set<string> }>();
        terminalInputs.set(sink, pairs);
        return pairs;
    };
    for (const arm of inserters) {
        const source = registry.getEntityById(arm.source.entity_id);
        const sink = registry.getEntityById(arm.sink.entity_id);
        if (source === null || sink === null || !Entity.isMachine(source) || !Entity.isMachine(sink)
            || terminalMachines.has(source.entity_id.id)) continue;
        intermediateMachines.add(source.entity_id.id);
        if (!terminalMachines.has(sink.entity_id.id)) continue;
        for (const { item_name: item } of source.outputs) {
            if (!arm.filtered_items.has(item) || !sink.inputs.has(item)) continue;
            const pairs = pairsAt(sink.entity_id.id);
            const pair = pairs.get(item) ?? { sink: sink.entity_id.id, item, producers: new Set<string>() };
            pair.producers.add(source.entity_id.id);
            pairs.set(item, pair);
        }
    }
    for (const arm of inserters) {
        const items = witness.feeds.get(arm.entity_id.id);
        const sinkId = arm.sink.entity_id;
        if (items === undefined || !terminalMachines.has(sinkId.id)) continue;
        const sink = registry.getEntityById(sinkId);
        if (sink === null || !Entity.isMachine(sink)) continue;
        for (const item of items) {
            const pairs = pairsAt(sinkId.id);
            if (sink.inputs.has(item) && !pairs.has(item)) {
                pairs.set(item, { sink: sinkId.id, item, producers: new Set<string>() });
            }
        }
    }
    return { intermediateMachines, terminalInputs: [...terminalInputs.values()].flatMap(pairs => [...pairs.values()]) };
}

function zeroInventoryRun(values: readonly number[] | undefined, from: number, to: number, referenceMax = 0) {
    let run = 0, maxRun = 0;
    let firstStarvedTick: number | undefined;
    for (let tick = from; tick < to; tick++) {
        run = values?.[tick] === 0 ? run + 1 : 0;
        if (run > maxRun) maxRun = run;
        if (run > referenceMax) firstStarvedTick ??= tick;
    }
    return { maxRun, firstStarvedTick };
}

function referenceZeroRuns(stock: StockRecording, from: number, to: number, pairs: readonly IntermediateInput[]) {
    const limits = new Map<string, ItemMap<number>>();
    for (const { sink, item } of pairs) {
        const values = stockSeriesOf(stock.machines.find(row => row.machine_id === sink)?.inputs, item);
        const byItem = limits.get(sink) ?? new ItemMap<number>();
        byItem.set(item, zeroInventoryRun(values, from, to).maxRun);
        limits.set(sink, byItem);
    }
    return limits;
}

export function intermediateStarvation(stock: StockRecording, from: number, to: number,
    pairs: readonly IntermediateInput[], referenceMaxZero: ReadonlyMap<string, ItemMap<number>>) {
    for (const pair of pairs) {
        const values = stockSeriesOf(stock.machines.find(row => row.machine_id === pair.sink)?.inputs, pair.item);
        const referenceMax = referenceMaxZero.get(pair.sink)?.get(pair.item) ?? 0;
        const { maxRun, firstStarvedTick } = zeroInventoryRun(values, from, to, referenceMax);
        if (firstStarvedTick !== undefined) return { ...pair, maxRun, referenceMax, firstStarvedTick };
    }
    return null;
}

function starvationFeed(starved: IntermediateInput, drafts: readonly FeedDraft[], masks: ReadonlyMap<string, Uint8Array>,
    feeds: Witness["feeds"], phase: number) {
    const draft = drafts.find(draft => masks.has(draft.arm) && starved.producers.has(draft.sink))
        ?? drafts.find(draft => masks.has(draft.arm) && draft.sink === starved.sink && feeds.get(draft.arm)?.has(starved.item));
    return draft === undefined ? null : { draft, phase };
}

function failedFeed(run: TrialRun, drafts: readonly FeedDraft[], masks: ReadonlyMap<string, Uint8Array>,
    witness: Witness, master: string, period: number, shift: number, native: boolean, span?: { begin: number; end: number }) {
    const stock = run.machine_stock;
    if (stock === undefined) return null;
    const grid = settledGrid(run, master, period);
    const table = run.timetable?.find(row => row.inserter_id === master);
    const maskPhase = grid !== null && table !== undefined
        ? (index: number) => phaseOf(table.positionAt(grid.zero + index) - shift, period)
        : run.timetable === undefined && run.clock_tick_at_start === 0 && span !== undefined
            ? (index: number) => phaseOf(index + 1 - shift, period) : null;
    if (maskPhase === null) return null;
    const begin = span?.begin ?? (native ? 1 : grid!.first);
    const end = span?.end ?? Math.min(begin + period, stock.ticks);
    let firstMiss: { opening: number; sink: string; product: ItemRef; close: number } | undefined;
    for (const [id, { effective, ledger }] of witness.terminal) {
        const hand = stock.inserters.find(row => row.inserter_id === id);
        const arm = witness.plan.run.entity_registry.getEntityByIdOrThrow(witness.plan.entity_ids.get(id)!);
        if (hand === undefined || !Entity.isInserter(arm)) continue;
        for (let i = begin; i < end && i < (firstMiss?.opening ?? Infinity); i++) {
            const phase = maskPhase(i);
            if (!effective[phase] || effective[phaseOf(phase - 1, period)]) continue;
            let close = i + 1;
            while (close < stock.ticks && effective[maskPhase(close)]) close++;
            let until = close;
            while (until < stock.ticks && !effective[maskPhase(until)]) until++;
            if (until >= stock.ticks) continue;
            let landed = 0;
            for (let j = i; j < until; j++) landed += Math.max(0, hand.held[j - 1] - hand.held[j]);
            if (landed !== ledger.items / ledger.hands) {
                firstMiss = { opening: i, sink: arm.source.entity_id.id, product: ledger.item, close };
                break;
            }
        }
    }
    if (firstMiss === undefined) return null;
    const { opening, sink, product, close } = firstMiss;
    const machine = stock.machines.find(row => row.machine_id === sink);
    const output = stockSeriesOf(machine?.outputs, product);
    if (machine === undefined || output === undefined) return null;
    let nextCraft = opening;
    while (nextCraft < Math.min(stock.ticks, close + period) && output[nextCraft] <= output[opening - 1]) nextCraft++;
    // A delayed input hand that refills a missing ingredient ahead of the next output implicates its own route.
    for (const draft of drafts.filter(draft => draft.sink === sink)) {
        const hand: InserterHandSeries | undefined = stock.inserters.find(row => row.inserter_id === draft.arm);
        const bits = masks.get(draft.arm);
        if (hand === undefined || bits === undefined) continue;
        for (let i = opening; i < Math.min(nextCraft + 1, stock.ticks); i++) {
            if (hand.held[i - 1] <= hand.held[i]) continue;
            const item = hand.held_item[i - 1];
            if (item === null || stockSeriesOf(machine.inputs, item)?.[opening - 1] !== 0) continue;
            let cutoff = opening - 1;
            while (cutoff > Math.max(1, opening - period) && (bits[maskPhase(cutoff)] || !bits[maskPhase(cutoff - 1)])) cutoff--;
            if (!bits[maskPhase(cutoff)]) return { draft, phase: maskPhase(cutoff) };
        }
    }
    const incoming = drafts.filter(draft => draft.sink === sink && masks.has(draft.arm));
    return incoming.length === 1 ? { draft: incoming[0], phase: maskPhase(opening) } : null;
}

interface SupplyInputs {
    master: string;
    outputMasks: ReadonlyMap<string, Uint8Array>;
    drafts: FeedDraft[];
    terminalInputs: readonly IntermediateInput[];
    referenceMaxZero: ReadonlyMap<string, ItemMap<number>>;
    drainedCycles: number;
    drainedStock: Record<string, MachineStartStock> | undefined;
    referenceWakes: number;
    candidates: readonly WitnessBus[];
}

function prepareSupplyInputs(witness: Witness, graph: PlannerGraph, reference: TrialRun): SupplyInputs | null {
    const { plan: { config, logger, run }, terminal } = witness;
    const period = run.duration.ticks;
    const master = terminal.keys().next().value!;
    const grid = settledGrid(reference, master, period);
    if (grid === null || grid.first + 2 * period > grid.stock.ticks) return null;
    const outputMasks = new Map([...terminal].map(([id, row]) => [id, row.effective]));
    if (!nativeMatches(reference, outputMasks, master, period)) return null;
    const terminalBuses = new Map<string, WitnessBus>();
    for (const [id, { effective, ledger }] of terminal) {
        const bus = terminalWitnessBus(effective, ledger.hands);
        if (bus === null) return null;
        terminalBuses.set(id, bus);
    }
    const drafts = draftFeeds(witness, graph, reference, grid, terminalBuses, period);
    logger.debug(`Supply clock inputs: ${JSON.stringify([[...terminalBuses], drafts.map(draft =>
        [draft.arm, draft.bus, "width" in draft.kind ? draft.kind.width : draft.kind.direct.removed.length])])}`);
    if (drafts.length === 0) return null;
    const { intermediateMachines, terminalInputs } = terminalSupplyOf(witness);
    const referenceEnd = grid.first + 2 * period;
    const referenceMaxZero = referenceZeroRuns(grid.stock, grid.first, referenceEnd, terminalInputs);
    const { drainedSettledBins } = witnessHorizons(period);
    const drainedCycles = DRAINED_WARMUP_BINS + drainedSettledBins + 1;
    const drainedStock = (intermediateMachines.size > 0 || terminalInputs.length > 0) && drainedCycles * period < SIMULATION_BUDGET_TICKS
        ? Object.fromEntries<MachineStartStock>(Object.entries(witness.settled_boundaries[1].machines).map(([id, row]) => {
            const merged = new ItemMap([...row.outputs, ...row.inputs].map(({ item, quantity }) => [item, quantity]));
            const items = [...merged].sort(([a], [b]) => compareItems(a, b)).map(([item, quantity]) => ({ item, quantity }));
            return [id, intermediateMachines.size === 0 || intermediateMachines.has(id)
                ? { items: items.map(({ item }) => ({ item, quantity: 0 })), crafting_progress: 0, bonus_progress: 0 }
                : { items, crafting_progress: Math.max(0, row.crafting_progress), bonus_progress: Math.max(0, row.bonus_progress) }];
        })) : undefined;
    const referenceWakes = wakeUpsOfStock({ ...grid.stock, ticks: referenceEnd }, inserterEnds(config), grid.first).wake_ups_per_minute;
    const candidates = [...terminalBuses.values(), ...drafts.map(draft => draft.bus)];
    return { master, outputMasks, drafts, terminalInputs, referenceMaxZero, drainedCycles, drainedStock, referenceWakes, candidates };
}

function compileSupplyWindows(witness: Witness, supply: SupplyInputs, outputWindows: Map<string, OpenRange[]>,
    audit: (run: TrialRun, driven: Map<string, OpenRange[]>, cycles: number, shift: number, firstCycle?: number) => void): BlueprintGenerationResult | undefined {
    const { plan, options, terminal, output_witness } = witness;
    const { config, logger, run } = plan;
    const period = run.duration.ticks;
    const { master, outputMasks, drafts, terminalInputs, drainedCycles, drainedStock, referenceWakes, candidates } = supply;
    const ends = inserterEnds(config);
    const swings = fractionalSwingsOf(run.output_cycle_plan);
    // Gate checks use stock to assess the clock and request a timetable only when needed.
    const gateRecord = { ...swings, machine_stock: true, factorio_states: false,
        without_transitions: true, record_histories: false, without_output_lines: true } as const;
    const clockRecord = { ...gateRecord, record_timetable: true, timetable_span_only: true, align_fill: true,
        timeline_recording: { window_cycle_ticks: period, max_ticks: 0 } } as const;
    const { settledBins, marginBins, drainedSettledBins } = witnessHorizons(period);
    const marginCycles = marginBins + 2;
    const referenceMaxZero = terminalInputs.length > 0 && marginCycles * period < SIMULATION_BUDGET_TICKS
        ? withTickPurpose("long_run", () => {
            const refMargin = runClockOnBuild(config, outputWindows, period, logger, {
                ...gateRecord, stock_detail: "hand-inputs", align_fill: true, simulate_window_cycles: marginCycles,
            }, run.inserter_clocks);
            const grid = settledGrid(refMargin, master, period);
            if (grid === null) return supply.referenceMaxZero;
            const end = grid.first + marginBins * period;
            return end <= grid.stock.ticks ? referenceZeroRuns(grid.stock, grid.first, end, terminalInputs) : supply.referenceMaxZero;
        })
        : supply.referenceMaxZero;
    const { start_shifts } = output_witness;
    const leftOpen = new Set<string>();
    const attempts = new Map<string, number>();
    let widenings = 0, salvages = 0;
    const groupOf = (draft: FeedDraft) => "direct" in draft.kind ? draft.peer ?? draft.arm : JSON.stringify([draft.kind.peer, draft.bus]);
    for (;;) {
        const masks = new Map(outputMasks);
        for (const draft of drafts) {
            if (leftOpen.has(draft.arm)) continue;
            const bits = draftMask(draft, period);
            if ([...draft.protectedTicks].every(tick => bits[tick]) && encodeWitnessGate(bits, draft.arm, draft.bus, 0) !== null) {
                masks.set(draft.arm, bits);
            }
        }
        if (masks.size === terminal.size) return;
        const openFeeds = [...witness.feeds.keys()].filter(id => !masks.has(id));
        const program = coverWitnessMasks(period, candidates, masks, openFeeds);
        if (program === null) return;
        const windows = witnessWindows(program);
        const sample = (shift: number, cycles: number, options: ClockTrialOptions) => runClockOnBuild(config, windows, period, logger,
            { ...gateRecord, ...options, main_clock_shift: shift, simulate_window_cycles: cycles }, run.inserter_clocks);
        const firstHolds = (replay: TrialRun) => replay.first_cycle_stability?.holds === true
            && replay.first_cycle_stability.actual_output_items === run.total_expected_output;
        const diagnoseClock = (shift: number, cycles: number, native: boolean, span?: { begin: number; end: number }) =>
            failedFeed(sample(shift, cycles, { ...clockRecord, stock_detail: "full" }), drafts, masks, witness, master, period, shift, native, span);
        const check = (replay: TrialRun, count: number, shift: number) => {
            const grid = settledGrid(replay, master, period);
            if (grid === null || grid.first + count * period > grid.stock.ticks) return false;
            for (const [id, { ledger }] of terminal) {
                const held = grid.stock.inserters.find(row => row.inserter_id === id)?.held;
                if (held === undefined) return false;
                for (let bin = 0; bin < count; bin++) {
                    const start = grid.first + bin * period;
                    let landed = 0;
                    for (let i = start; i < start + period; i++) landed += Math.max(0, held[i - 1] - held[i]);
                    if (landed !== ledger.items) return false;
                }
            }
            try {
                audit(replay, windows, count, shift);
                return true;
            } catch (error) {
                if (!(error instanceof CodedError)) throw error;
                logger.debug(error.message);
                return false;
            }
        };
        const screened = withTickPurpose("planning", () => {
            const screen = sample(0, 4, { ...clockRecord, stock_detail: "wake-ups", first_cycle_stability: true });
            const checkedGrid = settledGrid(screen, master, period);
            if (checkedGrid === null || !nativeMatches(screen, masks, master, period)) return null;
            const wakes = wakeUpsOfStock({ ...checkedGrid.stock, ticks: checkedGrid.first + 2 * period }, ends, checkedGrid.first).wake_ups_per_minute;
            const firstFailed = !firstHolds(screen);
            const failed = firstFailed || !check(screen, 2, 0);
            return { wakes, failed, miss: failed ? diagnoseClock(0, 4, firstFailed) : null };
        });
        if (screened === null) return;
        const { wakes } = screened;
        let { failed, miss } = screened;
        const checkDrained = (cycles: number, starvationBins: number, auditBins: number) => withTickPurpose("long_run", () => {
            const start = { warmup_window_cycles: 0, start_stock: drainedStock };
            const drained = sample(0, cycles, { ...start, stock_detail: "hand-inputs" });
            const stock = drained.machine_stock;
            if (stock === undefined || drained.clock_tick_at_start !== 0 || stock.ticks < cycles * period) return { miss: null };
            const span = { begin: DRAINED_WARMUP_BINS * period, end: (DRAINED_WARMUP_BINS + starvationBins) * period };
            const starved = intermediateStarvation(stock, span.begin, span.end, terminalInputs, referenceMaxZero);
            if (starved !== null) {
                logger.debug(`Supply clock ran short of ${itemLabel(starved.item)} at ${starved.sink} after a drained start.`);
                const phase = phaseOf(starved.firstStarvedTick + 1, period);
                return { miss: starvationFeed(starved, drafts, masks, witness.feeds, phase) };
            }
            try {
                audit(drained, windows, auditBins, 0, DRAINED_WARMUP_BINS);
                return null;
            } catch (error) {
                if (!(error instanceof CodedError)) throw error;
                logger.debug(error.message);
                const full = sample(0, cycles, { ...start, stock_detail: "full" });
                return { miss: failedFeed(full, drafts, masks, witness, master, period, 0, false, span) };
            }
        });
        let drainedScreenUnattributed = false;
        if (!failed && drainedStock !== undefined) {
            // The fourth bin supplies the closing edge of the hand audit in the third bin.
            const drained = checkDrained(4, 2, 1);
            miss = drained?.miss ?? null;
            failed = miss !== null;
            drainedScreenUnattributed = drained !== null && miss === null;
        }
        for (const shift of start_shifts) {
            if (failed) break;
            if (shift === 0) continue;
            const checked = withTickPurpose("start_phase", () => {
                const following = sample(shift, 3, { ...clockRecord, stock_detail: "hand-items", first_cycle_stability: true });
                const firstFailed = !firstHolds(following);
                if (!firstFailed && !nativeMatches(following, masks, master, period, shift)) return null;
                const failed = firstFailed || !check(following, 1, shift);
                return { failed, miss: failed ? diagnoseClock(shift, 3, firstFailed) : null };
            });
            if (checked === null) return;
            ({ failed, miss } = checked);
        }
        logger.debug(`Supply clock screen: ${JSON.stringify({ wakes, referenceWakes, failed, miss: miss?.draft.arm, gates: masks.size })}`);
        if (!failed) {
            if (drainedScreenUnattributed || !(wakes < referenceWakes)) return;
            const checked = withTickPurpose("long_run", () => {
                const physical = sample(0, settledBins + 2, {
                    stock_detail: terminalInputs.length > 0 ? "hand-inputs" : "hand-items", align_fill: true,
                });
                const grid = settledGrid(physical, master, period);
                if (grid === null) return;
                const span = { begin: grid.first, end: grid.first + settledBins * period };
                if (span.end > grid.stock.ticks) return;
                if (!check(physical, settledBins, 0)) return { miss: diagnoseClock(0, settledBins + 2, false, span) };
                const starved = intermediateStarvation(grid.stock, span.begin, span.begin + marginBins * period, terminalInputs, referenceMaxZero);
                if (starved === null) return null;
                logger.debug(`Supply clock ran short of ${itemLabel(starved.item)} at ${starved.sink} in the settled run.`);
                const phase = phaseOf(starved.firstStarvedTick - grid.first, period);
                return { miss: starvationFeed(starved, drafts, masks, witness.feeds, phase) };
            });
            if (checked === undefined) return;
            failed = checked !== null;
            miss = checked?.miss ?? null;
        }
        if (!failed && drainedStock !== undefined) {
            const checked = checkDrained(drainedCycles, drainedSettledBins, drainedSettledBins);
            failed = checked !== null;
            miss = checked?.miss ?? null;
        }
        if (!failed) {
            const coldConfig: Config = { ...config, overrides: { ...config.overrides, judged_start: "cold" } };
            const cold = withTickPurpose("planning", () => runClockOnBuild(coldConfig, windows, period, logger, {
                ...swings, warmup_window_cycles: 0, observation_ticks: 6, factorio_states: false, record_timetable: true,
                counter_runs_through: true, without_transitions: true, record_histories: false,
            }, run.inserter_clocks));
            const coldFailure = [...masks].find(([id, bits]) => {
                const table = cold.timetable?.find(row => row.inserter_id === id);
                return table?.error !== null || [1, 2, 3, 4, 5].some(tick => {
                    const index = table.first_tick + tick - 1;
                    return table.positionAt(index) !== tick % period
                        || table.open(index) !== (tick >= 2 && Boolean(bits[tick % period]));
                });
            });
            if (coldFailure !== undefined) {
                logger.debug(`Supply clock failed its cold enable check on ${coldFailure[0]}.`);
                return;
            }
            const candidate = { ...plan, run: { ...run, stability_check: { ...run.stability_check } } };
            const left_open = new Map<string, AlwaysOnReason>(openFeeds.filter(id => !run.always_enabled_by_config.has(id))
                .map(id => [id, { kind: "output-witness" }]));
            const validate_windows = (exported: Map<string, OpenRange[]>) => validateCompiledWindows(exported, masks, period);
            try {
                const compact = checkedClock(candidate, { windows, belt: clockBeltOf(config, run.entity_registry, windows),
                    lane_hand_room: new Map(), fuel_hand_room: new Map(), as_built_run: null }, windows, options,
                { left_open, witness_program: program, validate_windows });
                if (compact.stability_check.holds && compact.stability_check.as_built?.holds && !compact.chest_drills?.length) {
                    return { ...compact, output_witness: { ...output_witness,
                        feed_gates: { wake_ups_per_minute: wakes, reference_wake_ups_per_minute: referenceWakes } } };
                }
                logger.debug(`Supply clock did not hold as built: ${JSON.stringify(compact.stability_check)}`);
            } catch (error) {
                if (!(error instanceof CodedError)) throw error;
                logger.debug(error.message);
            }
            return;
        }
        if (miss === null) return;
        const { draft, phase } = miss;
        const key = groupOf(draft);
        const group = drafts.filter(member => groupOf(member) === key && masks.has(member.arm));
        const tried = attempts.get(key) ?? 0;
        const wider = group.flatMap(member => {
            const { kind, bus } = member;
            const next = "direct" in kind ? widenDirectWitnessMask(kind.direct, bus, phase) : {
                ...kind,
                width: nextWitnessWidth(kind.width, drafts.flatMap(other =>
                    "peer" in other.kind && other.kind.peer === kind.peer ? [other.kind.width] : []), kind.swing, kind.fullDuty),
            };
            if (next === null) return [];
            const proposed: FeedDraft = { ...member, kind: "flags" in next ? { direct: next } : next };
            const bits = draftMask(proposed, period);
            const previous = masks.get(member.arm)!;
            return previous.every((bit, tick) => bit <= bits[tick]) && previous.some((bit, tick) => bit < bits[tick])
                && encodeWitnessGate(bits, member.arm, bus, 0) !== null ? [proposed] : [];
        });
        if (tried < 4 && widenings < 8 && wider.length > 0) {
            for (const proposed of wider) drafts[drafts.findIndex(member => member.arm === proposed.arm)] = proposed;
            attempts.set(key, tried + 1);
            widenings++;
        } else if (salvages < 4 && group.length > 0) {
            for (const member of group) leftOpen.add(member.arm);
            salvages++;
        } else return;
    }
}

function validateCompiledWindows(windows: ReadonlyMap<string, OpenRange[]>, masks: ReadonlyMap<string, Uint8Array>, period: number) {
    if (windows.size !== masks.size || [...masks].some(([arm, bits]) =>
        !effectiveBits(windows.get(arm) ?? [], period).every((bit, i) => bit === bits[i]))) {
        witnessRefusal("Export changed the supply or output enable windows.");
    }
}
