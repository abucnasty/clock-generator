import { groupBy, pushTo } from "../common/group-by";
import { sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import Fraction, { fraction } from '../data-types/fraction';
import { Entity, handSizeFor } from '../entities';
import { beltLanesOfFacts, LaneTrait } from '../entities/traits/lane';
import { laneFactsOfConfig } from '../entities/traits/build-traits';
import { LaneFactsOfBuild } from '../entities/traits/lane-facts';
import { fractionOf } from '../entities/traits/ratio';
import { beltSpeedOf, laneItemsPerSecond, laneStackFor } from '../entities/belt/belt-speed';
import { MiningDrill } from '../entities/drill/mining-drill';
import type { Logger } from '../common/logger';
import { OutputCyclePlan } from '../crafting/sequence/cycle/output-cycle';
import { createEntityRegistryFromConfig } from '../crafting/sequence/config-registry';
import { TargetProductionRate } from '../crafting/generate/target-production-rate';
import { buildToNameOf } from '../crafting/names/build-names';
import { capitalized, lanesInSentence, type BuildToName } from '../crafting/names/entity-name';
import { describeLanes, LaneCapacityError, LaneCapacityIssue, LaneFlowKind, LaneRateError, LaneRateIssue, SharedLaneSupplyError, SharedLaneSupplyIssue } from './errors';
import { formatRate } from "./feasibility-errors";
import { CAPACITY_ROUNDING_PARTS } from "./setpoint-rate";
import { dropSideLane } from './drop-side';
import { isEitherLaneBelt } from '../entities/inserter/inserter';
import { Config } from './schema';
import type { OutputLinesEvidence } from '../crafting/plan/core-result';
import type { OutputLinesTerminalLane } from './output-lines';
import { endsOfDrops, plannedOutputLinesOf, type PlannedOutputLines } from './output-lines-plan';
import { outputLineDropKey } from '../entities/belt/join/output-line';

// ============================================================================
// Belt lane capacity
// ============================================================================
//
// A belt lane carries its belt's items a second per lane (half the belt's speed) times the lane's stack size: its Lane
// trait's ceiling (entities/traits/lane.ts), read here as the exact fraction it is. What the
// inserters of one unit take from a lane, or drop onto it, at the target is read off the planner's own transfer plan:
// each inserter's hands a cycle of an item times its hand for the item, over the cycle's seconds. Those hands are the
// target's demand cut into hands, so the swing count cancels: the rate is what the target asks, not a clock's windows.
//
// Takes and drops are summed apart. A take of an item can come from every lane of the belt that lists it (the near lane
// is a preference, not a limit); a drop goes to its `drop.lane` when it has one, else to the lanes that list the item.
// An either-lane belt (its item on lane 1, lane 2 empty, drops that name no lane) is supplied on lane 1 only, but what is
// dropped on it can land on either side.
// Each set of lanes of a belt is checked against the flows that can only use lanes of that set, so a config is refused
// only when no split of the flows over the lanes fits.
//
// The config describes one unit, and a lane says whether the copies share it or each copy has one of its own (its
// `sharing`). A lane over capacity in one unit is refused. What the copies take from lanes they share is summed and
// refused above what the lanes get, their supply rate; what they drop onto lanes they share is summed and only warned
// of above capacity. The warnings read the side of a drop that can use both lanes (an either-lane belt, or an item on both
// lanes and no `drop.lane`) where the configuration gives it (drop-side.ts): the drops of one side land on one lane, so the
// copies, or one unit alone, can overfill it while both lanes together have room. The checked lanes read the same sides.

/** One unit's flow of items onto or off belt lanes, by one inserter */
interface LaneFlow {
    inserter_id: number;
    belt_id: number;
    kind: LaneFlowKind;
    /** The lanes it can use, by place in the belt's `lanes` */
    lanes: number[];
    /** The lanes it can use where a drop onto an either-lane belt is held to the lane its side gives (drop-side.ts) */
    side_lanes: number[];
    /** The lanes it can use where every drop that can use both lanes is held to the lane its side gives: the reading of the warnings and the checked lanes */
    landing_lanes: number[];
    items_per_second: Fraction;
}

/** What one set of lanes of a belt is asked for by one unit, against what it carries */
export interface LaneLoad {
    kind: LaneFlowKind;
    belt_id: number;
    lanes: number[];
    inserter_ids: number[];
    items_per_second: Fraction;
    capacity_per_second: Fraction;
}

interface OutputLinesLoad extends LaneLoad {
    terminals: (OutputLinesTerminalLane & { capacity: number })[];
    graph_drops: { inserter: number; copy: number }[];
    has_legacy_drops: boolean;
    every_end_named: boolean;
}

const above = (a: Fraction, b: Fraction): boolean => a.subtract(b).get_numerator > 0;

/** One rate over another, by more than the noise of the decimals a config states (CAPACITY_ROUNDING_PARTS) */
const aboveRounded = (a: Fraction, b: Fraction): boolean => above(a, b.multiply(fraction(CAPACITY_ROUNDING_PARTS + 1, CAPACITY_ROUNDING_PARTS)));

/**
 * The lanes, by place in the belt's `lanes`, that an inserter's drop of an item can land on: its `drop.lane` when it has
 * one, else the lanes that list the item. A drop spot with no lane (an either-lane drop) says nothing of the side the
 * inserter drops on, so its drops can fill both.
 */
export function dropLanesOf(belt: Pick<Config['belts'][number], 'lanes'>, sink: { drop?: { lane?: 1 | 2; position: number } }, item: ItemRef): number[] {
    if (sink.drop !== undefined && sink.drop.lane === undefined) return [1, 2];
    if (sink.drop !== undefined) return [sink.drop.lane!];
    return belt.lanes.flatMap((lane, index) => sameItem(lane.ingredient, item) ? [index + 1] : []);
}

/** What a set of lanes of a belt carries at most, items a second: each lane's capacity at its stack size */
export function lanesCapacityOf(belt: Config['belts'][number], lanes: readonly number[]): Fraction {
    const belt_speed = beltSpeedOf(belt.type);
    return lanes.reduce((sum, lane) => sum.add(laneItemsPerSecond(belt_speed, laneStackFor(belt, lane))), fraction(0));
}

/**
 * The flows of one unit at the target, from the planner's transfer plan, each with its lanes all three ways: a drop is held
 * to the lane its side gives (drop-side.ts), where the side is known and the configuration states no output belt, in
 * `side_lanes` on an either-lane belt only, and in `landing_lanes` wherever it can use both lanes. The plan is made once.
 */
function laneFlowsOf(
    config: Config,
    on_lines: ReadonlySet<number> = new Set(),
    cycle = ratePlanOf(config),
    drop_lanes?: ReadonlyMap<number, 1 | 2>,
    pre_side_feed_inserters?: ReadonlySet<number>,
): LaneFlow[] {
    const read_sides = config.output_belt === undefined;
    const seconds = cycle.total_duration_ticks.divide(60);
    const flows: LaneFlow[] = [];
    for (const transfer of cycle.entity_transfer_map.values()) {
        if (!Entity.isInserter(transfer.entity)) continue;
        const inserter_id = transfer.entity.entity_id.number;
        const inserter = config.inserters.find((it, index) => (it.id ?? index + 1) === inserter_id);
        if (inserter === undefined) continue;
        for (const item of transfer.item_transfers) {
            const items_per_second = item.transfer_count.multiply(handSizeFor(transfer.entity, item.item_name)).divide(seconds);
            if (items_per_second.get_numerator <= 0) continue;
            const listing = (belt: Config['belts'][number]) => belt.lanes.flatMap((lane, index) => sameItem(lane.ingredient, item.item_name) ? [index + 1] : []);
            const source = inserter.source;
            const from = source.type === 'belt' ? config.belts.find(it => it.id === source.id) : undefined;
            if (from !== undefined && listing(from).length > 0) {
                flows.push({ inserter_id, belt_id: from.id, kind: 'take', lanes: listing(from), side_lanes: listing(from), landing_lanes: listing(from), items_per_second });
            }
            const sink = inserter.sink;
            const onto = sink.type === 'belt' ? config.belts.find(it => it.id === sink.id) : undefined;
            // a drop on the output lines is held to the lanes at their ends (`outputLinesLoads`), not to the belt it drops on
            if (onto !== undefined && sink.type === 'belt' && !on_lines.has(inserter_id)) {
                const side = !read_sides || pre_side_feed_inserters?.has(inserter_id)
                    ? null
                    : (sink.drop_capture === undefined ? drop_lanes?.get(inserter_id) : undefined) ?? dropSideLane(inserter, sink);
                const lanes = dropLanesOf(onto, sink, item.item_name);
                const sided = side === null ? lanes : [side];
                if (lanes.length > 0) flows.push({ inserter_id, belt_id: onto.id, kind: 'drop', lanes, side_lanes: isEitherLaneBelt(config.inserters, onto.id) ? sided : lanes,
                    landing_lanes: lanes.length === 2 ? sided : lanes, items_per_second });
            }
        }
    }
    return flows;
}

function ratePlanOf(config: Config): OutputCyclePlan {
    return OutputCyclePlan.forRates(TargetProductionRate.fromConfig(config.setpoint), createEntityRegistryFromConfig(config), config);
}

/**
 * Every set of lanes of a belt that some flow of one unit is held to, with all the flows that can only use lanes of
 * it, takes and drops apart; ordered by belt, kind and lanes, a single lane before both.
 */
export function laneLoads(config: Config, cycle?: OutputCyclePlan): LaneLoad[] {
    return loadsOf(laneFlowsOf(config, undefined, cycle), config);
}

/** The belts that the drops planned on the output lines are put on */
function lineBeltsOf(config: Config, planned: PlannedOutputLines | null): ReadonlySet<number> {
    return new Set((planned?.drops ?? []).flatMap(drop => {
        const sink = config.inserters.find((it, index) => (it.id ?? index + 1) === drop.inserter)?.sink;
        return sink?.type === 'belt' ? [sink.id] : [];
    }));
}

/**
 * The loads the lanes exactly full and the warnings weigh: those of `laneLoads` with the
 * drops the output lines plan (the inserters whose every drop is eligible for them, output-lines-plan.ts) left to
 * `outputLinesLoads`, which holds them to the lanes at the lines' ends. The checked lanes keep `laneLoads`: the sum of the
 * drops onto a belt, as for a hand section. The warnings read `landing_loads`, each drop held to the lane it lands on; on
 * the belts of the drops planned on the lines (`line_belts`), they read the sides of an either-lane belt only.
 */
function capacityLoadsOf(config: Config): { loads: LaneLoad[]; landing_loads: LaneLoad[]; line_belts: ReadonlySet<number> } {
    const planned = plannedOutputLinesOf(config);
    const line_belts = lineBeltsOf(config, planned);
    const flows = laneFlowsOf(config, planned?.inserters);
    return { loads: loadsOf(flows, config), line_belts,
        landing_loads: loadsOf(flows.map(flow => ({ ...flow, lanes: line_belts.has(flow.belt_id) ? flow.side_lanes : flow.landing_lanes })), config) };
}

/** The most end lanes of one part of the output lines whose every set is weighed; a part with more is weighed whole */
const MOST_ENDS_WEIGHED = 12;

/**
 * What the drops the output lines plan ask of the lanes at their ends, every copy's drop together: the lines are the
 * build's own, so the copies are not multiplied again. A drop reaches the ends `endsOfDrops` gives it; each end is one
 * physical lane, counted once however many routes reach it (a priority splitter whose outputs join again), and a shut
 * end carries nothing away. A drop that legacy planning keeps (a fallback) and that puts items on a config lane an end
 * names shares that end with the lines' drops: it reaches the ends of its lanes, and a lane of it that no end names as
 * itself, with each copy the lines do not hold. For each set of ends that the drops reaching only it use whole, the
 * drops' items a second against what those ends carry: a split of the drops over their ends fits only where every set
 * fits (each drop's rate is one copy's, from the transfer plan). A set that holds no drop of the lines is legacy
 * planning's own. Ordered by belt, then lanes. None where no drop is planned on the lines.
 */
export function outputLinesLoads(config: Config, planned: PlannedOutputLines | null = plannedOutputLinesOf(config), cycle?: OutputCyclePlan): OutputLinesLoad[] {
    if (planned === null) return [];
    const rates = new Map<number, Fraction>();
    for (const flow of laneFlowsOf(config, undefined, cycle)) {
        if (flow.kind === 'drop') rates.set(flow.inserter_id, (rates.get(flow.inserter_id) ?? fraction(0)).add(flow.items_per_second));
    }
    const reached = endsOfDrops(planned);
    const terminal = new Map(planned.line.terminal_lanes.map(lane => [lane.line, lane]));
    const shut = new Set(planned.line.layout.lines.filter(line => line.end === 'shut').map(line => line.id));
    // a config lane that no end names, by its own key
    const LANE = 'lane:';
    const laneKey = (belt: number, lane: number) => `${LANE}${belt}/${lane}`;
    const laneOf = (key: string): { belt: number; lane: number } | undefined => {
        if (!key.startsWith(LANE)) return terminal.get(key);
        const [belt, lane] = key.slice(LANE.length).split('/').map(Number);
        return { belt, lane };
    };
    const capacityOf = (key: string): Fraction => {
        const lane = laneOf(key);
        const belt = lane === undefined ? undefined : config.belts.find(it => it.id === lane.belt);
        return shut.has(key) || lane === undefined || belt === undefined ? fraction(0) : lanesCapacityOf(belt, [lane.lane]);
    };
    type Weighed = { inserter: number; ends: string[]; rate: Fraction; copy?: number };
    const weighed: Weighed[] = planned.drops.map(drop => ({ inserter: drop.inserter, ends: reached.get(outputLineDropKey(drop.inserter, drop.copy)) ?? [], rate: rates.get(drop.inserter) ?? fraction(0), copy: drop.copy }))
        .filter(it => it.ends.length > 0 && it.rate.get_numerator > 0);
    // the drops legacy planning keeps, each with the copies the lines do not hold, that share an end with the lines' drops
    const ends_of_lane = new Map<string, string[]>();
    for (const [end, lane] of terminal) pushTo(ends_of_lane, `${lane.belt}/${lane.lane}`, end);
    const copies = config.setpoint.copies;
    const legacy = laneFlowsOf(config, planned.inserters, cycle).filter(flow => flow.kind === 'drop').map((flow): Weighed => {
        const held = planned.drops.filter(drop => drop.inserter === flow.inserter_id).length;
        return {
            inserter: flow.inserter_id, rate: flow.items_per_second.multiply(fraction(Math.max(0, copies - held))),
            ends: [...new Set(flow.lanes.flatMap(lane => ends_of_lane.get(`${flow.belt_id}/${lane}`) ?? [laneKey(flow.belt_id, lane)]))].sort(),
        };
    }).filter(it => it.rate.get_numerator > 0);
    const touched = new Set(weighed.flatMap(it => it.ends));
    for (let added = true; added;) {
        added = false;
        for (const it of legacy) {
            if (weighed.includes(it) || !it.ends.some(end => touched.has(end))) continue;
            weighed.push(it);
            for (const end of it.ends) touched.add(end);
            added = true;
        }
    }
    // the parts of the lines: drops that share an end are in one part
    const parts: { ends: Set<string>; drops: Weighed[] }[] = [];
    for (const it of weighed) {
        const touching = parts.filter(part => it.ends.some(end => part.ends.has(end)));
        const merged = { ends: new Set([...it.ends, ...touching.flatMap(part => [...part.ends])]), drops: [it, ...touching.flatMap(part => part.drops)] };
        for (const part of touching) parts.splice(parts.indexOf(part), 1);
        parts.push(merged);
    }
    const loads: OutputLinesLoad[] = [];
    for (const part of parts) {
        const ends = [...part.ends].sort();
        const sets = ends.length > MOST_ENDS_WEIGHED ? [ends]
            : Array.from({ length: 2 ** ends.length - 1 }, (_, k) => ends.filter((_, at) => ((k + 1) >> at) & 1));
        for (const set of sets) {
            const held = part.drops.filter(it => it.ends.every(end => set.includes(end)));
            // a set wider than its drops reach is weighed by the smaller set they use whole; one of legacy drops only is legacy planning's
            if (!held.some(it => it.copy !== undefined) || new Set(held.flatMap(it => it.ends)).size !== set.length) continue;
            const lanes = set.map(laneOf).filter(lane => lane !== undefined);
            const belt_id = lanes[0]?.belt ?? config.inserters.find((it, index) => (it.id ?? index + 1) === held[0].inserter)!.sink.id;
            loads.push({
                kind: 'drop', belt_id,
                lanes: [...new Set(lanes.filter(lane => lane.belt === belt_id).map(lane => lane.lane))].sort((a, b) => a - b),
                inserter_ids: [...new Set(held.map(it => it.inserter))].sort((a, b) => a - b),
                items_per_second: held.reduce((sum, it) => sum.add(it.rate), fraction(0)),
                capacity_per_second: set.reduce((sum, end) => sum.add(capacityOf(end)), fraction(0)),
                terminals: set.flatMap(end => {
                    const lane = terminal.get(end);
                    return lane === undefined ? [] : [{ ...lane, capacity: capacityOf(end).toDecimal() }];
                }),
                graph_drops: held.flatMap(({ inserter, copy }) => copy === undefined ? [] : [{ inserter, copy }]),
                has_legacy_drops: held.some(drop => drop.copy === undefined),
                every_end_named: set.every(end => terminal.has(end)),
            });
        }
    }
    return loads.sort((a, b) => a.belt_id - b.belt_id || a.lanes.length - b.lanes.length || (a.lanes[0] ?? 0) - (b.lanes[0] ?? 0));
}

/** The target's share the fullest set of terminal lanes can carry, and the lanes at that limit. */
export function outputLinesLimitOf(config: Config, loads: readonly OutputLinesLoad[] = outputLinesLoads(config)) {
    const bounded = loads.filter(load => load.items_per_second.get_numerator > 0);
    if (bounded.length === 0) return null;
    const ratios = bounded.map(load => load.capacity_per_second.divide(load.items_per_second));
    const ratio = ratios.reduce((least, value) => above(least, value) ? value : least);
    const tight = bounded.filter((_, index) => ratios[index].subtract(ratio).get_numerator === 0);
    const ends = new Map(tight.filter(load => load.every_end_named).flatMap(load => load.terminals)
        .map(terminal => [`${terminal.belt}/${terminal.lane}`, terminal] as const));
    const lanes = [...ends.values()].sort((a, b) => a.belt - b.belt || a.lane - b.lane)
        .map(({ belt, lane, capacity }) => ({ belt, lane, capacity }));
    return { ratio, belt_id: tight[0].belt_id, lanes };
}

/**
 * The loads of `laneLoads` (`loads`), and beside them the same flows with each drop held to the side it lands on where that
 * is known (`side_loads`, drop-side.ts), as the warnings read it (`capacityLoadsOf`): the drops of each side summed on their
 * own lane, a drop of unknown side on both. On a belt of the drops planned on the output lines, only the sides of an
 * either-lane belt are read. From one transfer plan. Only the checked lanes read `side_loads`; the refusal, the lanes exactly
 * full and the suggested target keep `laneLoads`, which reads a drop that names no lane as on every lane it can use.
 */
export function laneLoadsWithSides(
    config: Config,
    cycle?: OutputCyclePlan,
    drop_lanes?: ReadonlyMap<number, 1 | 2>,
    pre_side_feed_inserters?: ReadonlySet<number>,
): { loads: LaneLoad[]; side_loads: LaneLoad[] } {
    const flows = laneFlowsOf(config, undefined, cycle, drop_lanes, pre_side_feed_inserters);
    const line_belts = lineBeltsOf(config, plannedOutputLinesOf(config));
    const readsEitherOnly = (belt_id: number) => line_belts.has(belt_id) || isEitherLaneBelt(config.inserters, belt_id);
    return { loads: loadsOf(flows, config),
        side_loads: loadsOf(flows.map(flow => ({ ...flow, lanes: readsEitherOnly(flow.belt_id) ? flow.side_lanes : flow.landing_lanes })), config) };
}

/**
 * What the drops of one unit ask of lane `lane` of a belt, of `loads`, the belt's drops by the side they land on (`side_loads`):
 * the drops that land on it, none where all of them land on the other lane. A drop of unknown side can use both lanes: it
 * counts on both together, but where one lane is over what it carries by itself, on the other lane. `copies`: the units that
 * drop together.
 */
export function dropLoadOnLane(belt: Config['belts'][number], loads: readonly LaneLoad[], lane: number, copies: Fraction): Pick<LaneLoad, 'lanes' | 'items_per_second' | 'capacity_per_second'> {
    const alone = (of: number) => loads.find(load => load.lanes.length === 1 && load.lanes[0] === of);
    const itemsOf = (load: LaneLoad | undefined) => load?.items_per_second ?? fraction(0);
    const over = (load: LaneLoad | undefined) => load !== undefined && above(load.items_per_second.multiply(copies), load.capacity_per_second);
    const own = alone(lane), other = alone(3 - lane);
    const both = loads.find(load => load.lanes.length === 2);
    const either = both === undefined ? fraction(0) : both.items_per_second.subtract(itemsOf(own)).subtract(itemsOf(other));
    if (both !== undefined && either.get_numerator > 0 && !over(own) && !over(other)) return both;
    return { lanes: [lane], items_per_second: over(own) ? itemsOf(own) : itemsOf(own).add(either), capacity_per_second: lanesCapacityOf(belt, [lane]) };
}

function loadsOf(flows: LaneFlow[], config: Config): LaneLoad[] {
    const loads: LaneLoad[] = [];
    const groups = groupBy(flows, flow => `${flow.belt_id}|${flow.kind}`);
    const lane_facts = laneFactsOfConfig(config);
    for (const group of groups.values()) {
        const { belt_id, kind } = group[0];
        const belt = config.belts.find(it => it.id === belt_id)!;
        // what each lane carries, by the Lane traits of this belt of the config
        const lanes_of_belt: readonly LaneTrait[] = beltLanesOfFacts(belt, lane_facts);
        const sets = new Map(group.map(flow => [flow.lanes.join(','), flow.lanes] as const));
        const all = [...new Set(group.flatMap(flow => flow.lanes))].sort((a, b) => a - b);
        // the two sides of an either-lane belt are each held to their lane: summed, they tell nothing more
        if (!isEitherLaneBelt(config.inserters, belt_id) || group.some(flow => flow.lanes.length === 2)) sets.set(all.join(','), all);
        for (const lanes of sets.values()) {
            const held = group.filter(flow => flow.lanes.every(lane => lanes.includes(lane)));
            loads.push({
                kind, belt_id, lanes,
                inserter_ids: [...new Set(held.map(flow => flow.inserter_id))].sort((a, b) => a - b),
                items_per_second: held.reduce((sum, flow) => sum.add(flow.items_per_second), fraction(0)),
                capacity_per_second: lanes.reduce((sum, lane) => sum.add(fractionOf(lanes_of_belt[lane - 1].items_per_second_ceiling)), fraction(0)),
            });
        }
    }
    return loads.sort((a, b) => a.belt_id - b.belt_id || a.kind.localeCompare(b.kind)
        || a.lanes.length - b.lanes.length || a.lanes[0] - b.lanes[0]);
}

/** Whether a load's lanes are all among those of another load of the same kind */
const isInside = (inner: LaneLoad, outer: LaneLoad): boolean => inner.belt_id === outer.belt_id && inner.kind === outer.kind
    && inner.lanes.every(lane => outer.lanes.includes(lane));

/** The loads over capacity, leaving out a set of lanes whose excess a smaller set already shows */
function overCapacity(loads: LaneLoad[], copies: Fraction): LaneLoad[] {
    const found: LaneLoad[] = [];
    for (const load of loads) {
        if (above(load.items_per_second.multiply(copies), load.capacity_per_second) && !found.some(other => isInside(other, load))) found.push(load);
    }
    return found;
}

const asIssue = (load: LaneLoad, copies: number): LaneCapacityIssue => ({
    kind: load.kind,
    belt_id: load.belt_id,
    lanes: load.lanes,
    inserter_ids: load.inserter_ids,
    items_per_second: load.items_per_second.toDecimal(),
    capacity_per_second: load.capacity_per_second.toDecimal(),
    copies,
});

/** What a lane limit holds: one copy's lanes, the lanes at the ends of the output lines, or what the copies together take from lanes */
type LaneLimitKind = 'one copy' | 'output lines' | 'shared';

/** One set of lanes as the refusal weighs it: what is asked of it, and what it gives */
export interface LaneLimit {
    readonly kind: LaneLimitKind;
    readonly load: LaneLoad;
    readonly asked: Fraction;
    readonly gives: Fraction;
}

/**
 * Source of truth: every lane load that `assertLaneCapacity` weighs, over its limit or not, from one transfer plan. First
 * the lanes of one copy, then the ends of the output lines, whose loads are every copy's already, then the takes of all
 * copies against what the lanes get: their supply rate, once for a lane the copies share and once for each copy on a lane
 * that is per copy.
 */
export function laneLimitsOf(config: Config, cycle: OutputCyclePlan = ratePlanOf(config)): LaneLimit[] {
    const copies = fraction(config.setpoint.copies);
    const planned = plannedOutputLinesOf(config);
    const loads = loadsOf(laneFlowsOf(config, planned?.inserters, cycle), config);
    const carried = (kind: LaneLimitKind) => (load: LaneLoad): LaneLimit => ({ kind, load, asked: load.items_per_second, gives: load.capacity_per_second });
    return [
        ...loads.map(carried('one copy')),
        ...outputLinesLoads(config, planned, cycle).map(carried('output lines')),
        ...loads.filter(load => load.kind === 'take').map((load): LaneLimit =>
            ({ kind: 'shared', load, asked: load.items_per_second.multiply(copies), gives: sharedLaneSupplyOf(config, load) })),
    ];
}

/** Whether a lane limit refuses. As for a machine, a take over the supply by no more than the noise of decimals is not over it. */
export const isOverLaneLimit = ({ kind, asked, gives }: LaneLimit): boolean => kind === 'shared' ? aboveRounded(asked, gives) : above(asked, gives);

/** The limits of a kind that refuse, leaving out a set of lanes whose excess a smaller set already shows */
function overLimits(limits: readonly LaneLimit[], kind: LaneLimitKind): LaneLimit[] {
    const found: LaneLimit[] = [];
    for (const limit of limits) {
        if (limit.kind === kind && isOverLaneLimit(limit) && !found.some(other => isInside(other.load, limit.load))) found.push(limit);
    }
    return found;
}

/** The refusal of one lane limit, as `assertLaneCapacity` throws it */
export const laneLimitError = (config: Config, limit: LaneLimit): LaneCapacityError | SharedLaneSupplyError => limit.kind === 'shared'
    ? new SharedLaneSupplyError([asSupplyIssue(config, limit)]) : new LaneCapacityError([asCapacityIssue(config, limit)]);

/** The loads of the output lines are every copy's already: an issue of them is told as of one copy */
const asCapacityIssue = (config: Config, { kind, load }: LaneLimit): LaneCapacityIssue => asIssue(load, kind === 'output lines' ? 1 : config.setpoint.copies);

function asSupplyIssue(config: Config, { load, gives }: LaneLimit): SharedLaneSupplyIssue {
    const per_copy = onePerCopy(laneFactsOfConfig(config), load);
    return { belt_id: load.belt_id, lanes: load.lanes, inserter_ids: load.inserter_ids, copies: config.setpoint.copies, per_copy,
        items_per_second: load.items_per_second.toDecimal(), supply_per_second: (per_copy ? gives.divide(fraction(config.setpoint.copies)) : gives).toDecimal() };
}

/** The lanes one unit's inserters ask for more than they carry, which refuse the config */
export function laneCapacityIssues(config: Config, cycle?: OutputCyclePlan, limits = laneLimitsOf(config, cycle)): LaneCapacityIssue[] {
    return [...overLimits(limits, 'one copy'), ...overLimits(limits, 'output lines')].map(limit => asCapacityIssue(config, limit));
}

/**
 * Whether every lane of a set is per copy, so that the copies do not add up on it. The empty lane of an either-lane belt
 * states no sharing, so nothing says it is per copy: the copies' drops that land there add up.
 */
const onePerCopy = (facts: LaneFactsOfBuild, load: Pick<LaneLoad, 'belt_id' | 'lanes'>): boolean =>
    load.lanes.every(lane => facts.lanesOf(load.belt_id)[lane - 1]?.sharing === 'per_copy');

/**
 * The drops over what their lanes carry that no refusal tells of, each lane told once: on lanes the copies share, those of
 * the copies together (`together`); with one copy, or on lanes that are per copy, those of one unit (`alone`).
 */
function overfilledByDrops(config: Config): { together: LaneLoad[]; alone: LaneLoad[] } {
    const several = above(fraction(config.setpoint.copies), fraction(1));
    const facts = laneFactsOfConfig(config);
    const { loads, landing_loads, line_belts } = capacityLoadsOf(config);
    const touching = (load: LaneLoad) => (other: LaneLoad) => other.belt_id === load.belt_id && other.lanes.some(lane => load.lanes.includes(lane));
    // what one unit is refused for is told by the refusal, which reads a drop that names no lane as on every lane that lists its item
    const refused = overCapacity(loads.filter(load => load.kind === 'drop'), fraction(1));
    const drops = landing_loads.filter(load => load.kind === 'drop' && !refused.some(touching(load)));
    const shared = (load: LaneLoad) => several && !onePerCopy(facts, asListed(config, load));
    const alone = config.output_belt !== undefined ? [] : overCapacity(drops.filter(load => !shared(load) && !line_belts.has(load.belt_id)), fraction(1));
    const together = overCapacity(drops.filter(shared), fraction(config.setpoint.copies)).filter(load => !alone.some(touching(load)));
    return { together, alone };
}

const asLandingIssue = (config: Config) => (load: LaneLoad): LaneCapacityIssue =>
    asIssue({ ...load, lanes: landedLanes(config, load) }, config.setpoint.copies);

/**
 * The drops within what a refusal allows one unit that are over capacity once every copy drops onto the lanes, which is
 * only a warning; lanes that are per copy are left out. What the copies take from the lanes they share is refused instead
 * (`sharedLaneSupplyIssues`).
 */
export function lanesSharedByCopies(config: Config): LaneCapacityIssue[] {
    return oneForEachBelt(config, overfilledByDrops(config).together).map(asLandingIssue(config));
}

/**
 * The lanes that the drops of one unit from one side of a belt overfill while the belt has room, which is only a warning:
 * of a build of one copy, or of lanes that are per copy. On a lane the copies share, `lanesSharedByCopies` tells of it.
 */
export function sidesOverfilledByOneCopy(config: Config): LaneCapacityIssue[] {
    return overfilledByDrops(config).alone.map(asLandingIssue(config));
}

/** A load of one side of an either-lane belt, as on its lane 1, which lists the belt's item and states the sharing of both sides */
function asListed(config: Config, load: LaneLoad): LaneLoad {
    return oneSide(config, load) ? { ...load, lanes: [1] } : load;
}

/**
 * The lanes the drops of a load land on, for its name. Drops that name no spot count on the one lane that lists their item;
 * where all of them face so that they land on the other lane, and that lane is empty, it is the other lane.
 */
function landedLanes(config: Config, load: LaneLoad): number[] {
    const belt = config.belts.find(it => it.id === load.belt_id);
    if (load.lanes.length !== 1 || config.output_belt !== undefined || belt === undefined) return load.lanes;
    const other = 3 - load.lanes[0];
    const lands_on_other = config.inserters.filter((it, index) => load.inserter_ids.includes(it.id ?? index + 1))
        .every(({ direction, sink }) => sink.type === 'belt' && sink.drop === undefined && dropSideLane({ direction }, sink) === other);
    return lands_on_other && !belt.lanes[other - 1]?.ingredient ? [other] : load.lanes;
}

/** Whether a load is one lane of an either-lane belt: lane 1, which lists its item, or the empty side */
const oneSide = (config: Config, load: Pick<LaneLoad, 'belt_id' | 'lanes'>): boolean =>
    load.lanes.length === 1 && isEitherLaneBelt(config.inserters, load.belt_id);

/** Of two or more loads, the one whose items are the most of what its lanes carry; the first of those that are equal */
export function heaviestLoad<T extends Pick<LaneLoad, 'items_per_second' | 'capacity_per_second'>>(loads: readonly T[]): T {
    return loads.reduce((heaviest, load) =>
        above(load.items_per_second.multiply(heaviest.capacity_per_second), heaviest.items_per_second.multiply(load.capacity_per_second)) ? load : heaviest);
}

/**
 * The loads over capacity, with the two sides of an either-lane belt made one: the heavier side, with the
 * inserters of both, so that the lane is not told of twice
 */
function oneForEachBelt(config: Config, over: LaneLoad[]): LaneLoad[] {
    return over.flatMap(load => {
        if (!oneSide(config, load)) return [load];
        const both = over.filter(other => other.belt_id === load.belt_id && other.kind === load.kind && oneSide(config, other));
        if (both[0] !== load) return [];
        return [{ ...heaviestLoad(both), inserter_ids: [...new Set(both.flatMap(it => it.inserter_ids))].sort((a, b) => a - b) }];
    });
}

/** The drops, within capacity in one unit and over it with no copy, whose copies together fill a set of lanes exactly */
export function lanesExactlyFull(config: Config, judged?: OutputLinesEvidence | null): LaneCapacityIssue[] {
    const copies = fraction(config.setpoint.copies);
    const full = capacityLoadsOf(config).loads.filter(load => load.kind === 'drop'
        && load.items_per_second.multiply(copies).subtract(load.capacity_per_second).get_numerator === 0);
    // a set of lanes whose subset is already exactly full is not told again
    const alone = full.filter(load => !full.some(other => other !== load && other.belt_id === load.belt_id
        && other.lanes.length < load.lanes.length && other.lanes.every(lane => load.lanes.includes(lane))));
    const lines_full = outputLinesLoads(config).filter(load => load.items_per_second.subtract(load.capacity_per_second).get_numerator === 0
        && !fullLoadChecked(load, judged));
    return [...alone.map(load => asIssue(load, config.setpoint.copies)), ...lines_full.map(load => asIssue(load, 1))];
}

/** With no result asked for, the graph contributors already passed preflight. Null means a result without evidence. */
function fullLoadChecked(load: OutputLinesLoad, judged: OutputLinesEvidence | null | undefined): boolean {
    if (load.has_legacy_drops || !load.every_end_named || judged === null) return false;
    if (judged === undefined) return true;
    if (judged.misses === null) return false;
    const isContributor = (inserter: number, copy: number) => load.graph_drops.some(drop => drop.inserter === inserter && drop.copy === copy);
    if (!load.graph_drops.every(drop => judged.statuses.some(status =>
        status.inserter === drop.inserter && status.copy === drop.copy && status.status === "graph"))) return false;
    return load.terminals.every(terminal => {
        const delivery = judged.deliveries.find(it => it.line === terminal.line && it.belt === terminal.belt && it.lane === terminal.lane);
        return delivery !== undefined && delivery.expected !== undefined && delivery.crossed > 0
            && Math.abs(delivery.crossed + delivery.free_travel - delivery.expected) <= 1e-9 * Math.max(1, delivery.expected)
            && !judged.misses!.some(miss => isContributor(miss.inserter, miss.copy)
                && (miss.belt === undefined || (miss.belt === terminal.belt && miss.lane === terminal.lane)));
    });
}

/**
 * How a note names the lanes of an issue: by their items (entity-name.ts), with their numbers always where `numbered` (a
 * note of the form, which the user finds the row by); by their numbers where no build is given
 */
export interface LaneNames {
    build: BuildToName;
    numbered: boolean;
}

/** The lanes of an issue in a sentence: "the grenade belt's lanes", "lane 1 of belt 1" without names */
function lanesNamed(issue: Pick<LaneCapacityIssue, 'lanes' | 'belt_id'>, names: LaneNames | undefined): string {
    return names === undefined ? describeLanes(issue)
        : lanesInSentence(issue.lanes.map(lane => ({ belt_id: issue.belt_id, lane })), names.build, { numbered: names.numbered });
}

/** The names of a config's lanes for a note of the form: by their items, with their numbers */
const formNames = (config: Config): LaneNames => ({ build: buildToNameOf(config), numbered: true });

/** "Both lanes of the grenade belt are exactly full at the target: the 7 copies drop 7 × 34.29 = 240 a second onto lanes that carry 240. ..." */
export function describeLanesExactlyFull(issue: LaneCapacityIssue, names?: LaneNames): string {
    const one = issue.lanes.length === 1;
    const lanes = lanesNamed(issue, names);
    const drops = issue.copies === 1
        ? `the build drops ${formatRate(issue.items_per_second)}`
        : `the ${issue.copies} copies drop ${issue.copies} × ${formatRate(issue.items_per_second)} = ${formatRate(issue.items_per_second * issue.copies, issue.capacity_per_second)}`;
    return `${lanes.charAt(0).toUpperCase()}${lanes.slice(1)} ${one ? 'is' : 'are'} exactly full at the target: ${drops} a second onto `
        + `${one ? 'a lane that carries' : 'lanes that carry'} ${formatRate(issue.capacity_per_second)}. Nothing is left over, so every hand has to land `
        + 'in a gap the others leave, and a wait is not made up later.';
}

/** The note for drops that fill their lanes exactly, the same in the log, the result and the live editor; null when none do */
export function lanesExactlyFullNote(issues: readonly LaneCapacityIssue[], names?: LaneNames): string | null {
    return issues.length === 0 ? null : issues.map(issue => describeLanesExactlyFull(issue, names)).join(' ');
}

/** The note for a config's lanes filled exactly by its drops, read from the config alone: null when the plan cannot be made */
export function lanesExactlyFullWarning(config: Config): string | null {
    try {
        return lanesExactlyFullNote(lanesExactlyFull(config), formNames(config));
    } catch {
        return null;
    }
}

/** "If the 3 copies share the iron plate lane (lane 1 of belt 1), they take 1.46 times what it carries (3 × 48 = 144 a second, of 99)." */
export function describeLaneSharedByCopies(issue: LaneCapacityIssue, names?: LaneNames): string {
    const total = issue.items_per_second * issue.copies;
    const one = issue.lanes.length === 1;
    return `If the ${issue.copies} copies share ${lanesNamed(issue, names)}, they ${issue.kind} ${(total / issue.capacity_per_second).toFixed(2)} `
        + `times what ${one ? 'it carries' : 'they carry'} (${issue.copies} × ${formatRate(issue.items_per_second)} = `
        + `${formatRate(total, issue.capacity_per_second)} a second, of ${formatRate(issue.capacity_per_second)}).`;
}

/**
 * The warning for lanes that only the copies summed ask too much of, the same in the log and in the live editor; null
 * when there are none.
 */
export function lanesSharedByCopiesNote(issues: readonly LaneCapacityIssue[], names?: LaneNames): string | null {
    if (issues.length === 0) {
        return null;
    }
    return `${issues.map(issue => describeLaneSharedByCopies(issue, names)).join(' ')} This is only a warning. If each copy has a lane of its own, `
        + 'set the lane to per copy.';
}

/** The warning for a config's lanes shared by its copies, read from the config alone: null when the plan cannot be made */
export function laneSharedByCopiesWarning(config: Config): string | null {
    try {
        return lanesSharedByCopiesNote(lanesSharedByCopies(config), formNames(config));
    } catch {
        return null;
    }
}

/** The warning for sides of belts that one copy's inserters overfill, read from the config alone: null when there are none or the plan cannot be made */
export function oneSideOverfilledWarning(config: Config): string | null {
    try {
        const issues = sidesOverfilledByOneCopy(config);
        if (issues.length === 0) return null;
        const names = formNames(config);
        return `${issues.map(issue => describeOverfilledSide(issue, names)).join(' ')} This is only a warning. Put some of them on the other side of the belt.`;
    } catch {
        return null;
    }
}

/** "The inserters drop 1.08 times what the iron gear wheel lane (lane 1 of belt 2) carries (130 a second, of 120)." */
function describeOverfilledSide(issue: LaneCapacityIssue, names: LaneNames): string {
    return `The inserters${issue.copies > 1 ? ' of each copy' : ''} drop ${(issue.items_per_second / issue.capacity_per_second).toFixed(2)} times what `
        + `${lanesNamed(issue, names)} carries (${formatRate(issue.items_per_second, issue.capacity_per_second)} a second, of ${formatRate(issue.capacity_per_second)}).`;
}

/** Logs, once for a generation, the warnings for drops that ask a lane for more than it carries: the copies' summed, and one copy's alone */
export function warnLanesSharedByCopies(config: Config, logger: Logger): void {
    for (const note of [laneSharedByCopiesWarning(config), oneSideOverfilledWarning(config)]) {
        if (note !== null) logger.warn(note);
    }
}

/** A lane, or both lanes of a belt that carry one item, that is per copy, and what one copy takes from it */
export interface OnePerCopyFeed {
    belt_id: number;
    lanes: number[];
    inserter_ids: number[];
    /** Items a second the inserters of one copy take from it at the target: the supply rate each copy's lane needs */
    items_per_second: number;
}

/**
 * The lanes that are per copy, each with the supply rate it needs: what the inserters of one copy take from it at the
 * target. A set of both lanes of a belt is listed only where both carry the same item, so that a take can use either.
 */
export function onePerCopyFeeds(config: Config): OnePerCopyFeed[] {
    const facts = laneFactsOfConfig(config);
    return laneLoads(config).filter(load => load.kind === 'take' && onePerCopy(facts, load)).filter(load => {
        if (load.lanes.length === 1) return true;
        const items = config.belts.find(belt => belt.id === load.belt_id)!.lanes.map(lane => lane.ingredient);
        return items.length === 2 && sameItem(items[0], items[1]);
    }).map(load => ({ belt_id: load.belt_id, lanes: load.lanes, inserter_ids: load.inserter_ids, items_per_second: load.items_per_second.toDecimal() }));
}

/** "The coal lane is per copy. The lane of each copy needs a supply rate of at least 36 a second, which the inserters of one copy take from it." */
export function describeOnePerCopyFeed(feed: OnePerCopyFeed, names?: LaneNames): string {
    const one = feed.lanes.length === 1;
    const lanes = lanesNamed(feed, names);
    return `${capitalized(lanes)} ${one ? 'is' : 'are'} per copy. ${one ? 'The lane' : 'The lanes'} of each copy `
        + `${one ? 'needs' : 'need'} a supply rate of at least ${formatRate(feed.items_per_second)} a second, which the inserters of one copy take from ${one ? 'it' : 'them'}.`;
}

/** The lanes whose stated supply rate is above what the lane can carry */
export function laneRateIssues(config: Pick<Config, 'belts'>): LaneRateIssue[] {
    const issues: LaneRateIssue[] = [];
    for (const belt of config.belts) {
        const belt_speed = beltSpeedOf(belt.type);
        belt.lanes.forEach((lane, index) => {
            const capacity = laneItemsPerSecond(belt_speed, laneStackFor(belt, index + 1));
            const rate = lane.supply_rate;
            if (rate !== undefined && above(fraction(rate), capacity)) {
                issues.push({ belt_id: belt.id, lane: index + 1, fact: 'supply rate', items_per_second: rate, capacity_per_second: capacity.toDecimal() });
            }
        });
    }
    return issues;
}

/** What a set of lanes gets for every copy together: each lane's supply rate, once for each copy on a lane that is per copy */
export function sharedLaneSupplyOf(config: Config, load: LaneLoad): Fraction {
    const copies = fraction(config.setpoint.copies);
    const facts = laneFactsOfConfig(config);
    return load.lanes.reduce((sum, lane) => {
        const lane_facts = facts.of(load.belt_id, lane as 1 | 2);
        const drill = config.drills?.configs.find(({ target }) => target.type === 'belt'
            && target.id === load.belt_id && target.drop.lane === lane);
        if (drill) return sum.add(MiningDrill.fromConfig(drill).production_rate.amount_per_second);
        return sum.add(fractionOf(lane_facts.supply_rate).multiply(lane_facts.sharing === 'per_copy' ? copies : fraction(1)));
    }, fraction(0));
}

/**
 * The lanes the copies take more from, summed, than the lanes get: their supply rate, once for a lane the copies share
 * and once for each copy on a lane that is per copy. A set of lanes whose excess a smaller set already shows is left
 * out. As for a machine, a take over the supply by no more than the noise of decimals is not over it.
 */
export function sharedLaneSupplyIssues(config: Config, cycle?: OutputCyclePlan, limits = laneLimitsOf(config, cycle)): SharedLaneSupplyIssue[] {
    return overLimits(limits, 'shared').map(limit => asSupplyIssue(config, limit));
}

/**
 * Throws when a lane cannot give or carry what the config asks of it: a stated supply rate above what the lane can
 * carry (LaneRateError); one unit's inserters taking from, or dropping onto, a lane more items a second than it
 * carries (LaneCapacityError); the copies taking from lanes they share more than the lanes get (SharedLaneSupplyError).
 * Call it once the planner has accepted the target, so that its own refusals come first.
 */
export function assertLaneCapacity(config: Config, cycle?: OutputCyclePlan): void {
    const rates = laneRateIssues(config);
    if (rates.length > 0) {
        throw new LaneRateError(rates);
    }
    const limits = laneLimitsOf(config, cycle);
    const issues = laneCapacityIssues(config, cycle, limits);
    if (issues.length > 0) {
        throw new LaneCapacityError(issues);
    }
    const shared = sharedLaneSupplyIssues(config, cycle, limits);
    if (shared.length > 0) {
        throw new SharedLaneSupplyError(shared);
    }
}
