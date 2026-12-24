import { ItemSet, sameItem, type ItemRef } from '../../data/item-ref';
import { CIRCUIT_LATENCY_TICKS } from '../../common/rule-constants';
import { OpenRange, TICKS_PER_SECOND } from '../../data-types';
import { fraction } from '../../data-types/fraction';
import type { GraphEdge } from '../../data-types/planner-graph';
import { amountVariance, Entity, handSizeFor } from '../../entities';
import { mainProductRateOf, traitsOf } from '../../entities/traits/traits-of';
import { CodedError, reasonOf } from '../maker-log';
import type { ItemStockSeries, StockRecording } from '../machine-stock';
import { markMachineOutputShares, markPlannedWithFractionalSwings, plannedTerminalSwingCount, plannedWithFractionalSwings, setPlannedTerminalSwingCount, usesEqualOutputShares, usesMachineOutputShares } from '../sequence/cycle/output-cycle';
import { EntityTransferCountMap } from '../sequence/cycle/swing-counts';
import { targetItemOf, targetMachinesOf } from '../sequence/cycle/target-ends';
import { cyclicUnion } from './takt-window-room';
import type { WitnessOutputAllowance } from './takt-output-hands';
import { type BlueprintGenerationResult, type GenerateClockOptions, type ItemQuantity } from './unclocked-run-types';
import { fractionalStartOf, setFractionalStart } from './fractional-swings';
import type { UnclockedRun } from './unclocked-run-build';

const SETTLED_BINS = 40;

const SETTLED_MARGIN_BINS = 12;

export const DRAINED_WARMUP_BINS = 2;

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


export function pairedOutputs(plan: UnclockedRun, outputs: ReadonlySet<string>) {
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
        const recipe_capacity = Number(BigInt(rate.get_numerator) * BigInt(period)
            / (BigInt(rate.get_denominator) * BigInt(2 * TICKS_PER_SECOND.get_numerator) * BigInt(hand)));
        const animation_capacity = Math.floor(period / (2 * swing));
        return { inserter: arm.entity_id.id, hand, pickup, swing, capacity: Math.min(recipe_capacity, animation_capacity) };
    });
    if (arms.length === 0 || arms.length !== outputs.size || targetMachinesOf(target, registry).length !== machines.size) {
        return witnessRefusal("The build has no complete set of target output inserters.");
    }
    const hand = arms[0].hand;
    if (arms.some(arm => arm.hand !== hand)) return witnessRefusal("The output inserters have different hand sizes.");
    const rate = run.target_production_rate.machine_production_rate.amount_per_tick;
    const numerator = BigInt(rate.get_numerator) * BigInt(period);
    const expected = run.total_expected_output;
    if (!Number.isSafeInteger(expected) || expected <= 0) return witnessRefusal("The target does not give a positive whole item count.");
    const requested = rate.toDecimal() * period;
    // Legacy decimal setpoints can be the nearest double to a rational rate (for example, 960/11).
    const exact = numerator === BigInt(expected) * BigInt(rate.get_denominator) || (typeof config.setpoint.items_per_second === "number"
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


export function effectiveBits(ranges: readonly OpenRange[], period: number, offset = 0): Uint8Array {
    const bits = new Uint8Array(period);
    for (const range of ranges) {
        for (let tick = range.start_inclusive; tick <= range.end_inclusive; tick++) {
            const phase = (tick + CIRCUIT_LATENCY_TICKS + offset) % period;
            bits[phase < 0 ? phase + period : phase] = 1;
        }
    }
    return bits;
}


export function openingsOf(bits: Uint8Array): number[] {
    const openings: number[] = [];
    for (let phase = 0; phase < bits.length; phase++) {
        if (bits[phase] && !bits[phase === 0 ? bits.length - 1 : phase - 1]) openings.push(phase);
    }
    return openings;
}


export function upstreamItems(edges: readonly GraphEdge[], machines: ReadonlySet<string>): Map<string, ItemSet> {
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


export function activeFeeds(stock: StockRecording, outputs: ReadonlySet<string>, auxiliary: ReadonlySet<string>,
    allowed: Witness["feeds"], shift?: number) {
    const feeds = new Map<string, ItemSet>();
    for (const arm of stock.inserters) {
        const id = arm.inserter_id;
        if (outputs.has(id) || auxiliary.has(id)) continue;
        const items = new ItemSet();
        const { held, held_item } = arm;
        let last: ItemRef | null = null;
        held_item.forEach((item, tick) => {
            if (item === null || sameItem(item, last) || held[tick] <= 0) return;
            items.add(item);
            last = item;
        });
        if (items.size === 0) continue;
        if ([...items].some(item => allowed.get(id)?.has(item) !== true)) {
            return witnessRefusal(`${id} moved an item outside the verified supply routes.`, { inserter: id, shift });
        }
        feeds.set(id, items);
    }
    return feeds;
}


export function boundaryAt(stock: StockRecording, index: number): StockBoundary {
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


export function withDeclaredOutputs(plan: UnclockedRun, ledger: readonly WitnessOutputAllowance[]): UnclockedRun {
    const run = plan.run;
    const by_id = new Map(ledger.map(arm => [arm.inserter, arm]));
    const swing_counts = EntityTransferCountMap.fromEntries([...run.swing_counts].map(([id, transfer]) => {
        const arm = by_id.get(id.id);
        if (arm === undefined) return [id, transfer];
        by_id.delete(id.id);
        const count = fraction(arm.hands, run.recipe_lcm);
        return [id, { ...transfer, total_transfer_count: count, item_transfers: [{ item_name: arm.item, transfer_count: count }] }];
    }));
    if (by_id.size !== 0) return witnessRefusal("The output plan has an incomplete hand ledger.");
    const output_cycle_plan = { ...run.output_cycle_plan, entity_transfer_map: swing_counts };
    if (usesMachineOutputShares(run.output_cycle_plan)) {
        markMachineOutputShares(output_cycle_plan, usesEqualOutputShares(run.output_cycle_plan));
    }
    if (plannedWithFractionalSwings(run.output_cycle_plan)) markPlannedWithFractionalSwings(output_cycle_plan);
    const fractional_start = fractionalStartOf(run.output_cycle_plan);
    if (fractional_start !== undefined) setFractionalStart(output_cycle_plan, fractional_start);
    const count = plannedTerminalSwingCount(run.output_cycle_plan);
    if (count !== undefined) setPlannedTerminalSwingCount(output_cycle_plan, count);
    return { ...plan, run: { ...run, output_cycle_plan, swing_counts,
        serializable_transfer_plan: { ...EntityTransferCountMap.serialize(swing_counts), computed_lcm: run.computed_lcm } } };
}
