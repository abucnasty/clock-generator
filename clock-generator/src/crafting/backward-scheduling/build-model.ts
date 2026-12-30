import type { InserterConfig } from "../../config";
import type { Config } from "../../config/schema";
import { composedPeriod } from "../../config/setpoint-rate";
import type { ItemRef } from "../../data/item-ref";
import { FactorioDataService } from "../../data/factorio-data-service";
import Fraction, { fraction } from "../../data-types/fraction";
import type { InserterLandsIn, MachineNode, PlacementLandsIn, PlannerFacts, PlannerNode, YieldFacts } from "../../data-types/planner-facts";
import { fractionOf } from "../../entities/traits/ratio";
import { toPlannerFacts } from "../facts/to-planner-facts";
import { withInternalTerminalSwingCount } from "../generate/output-swing-pass";
import { TargetProductionRate } from "../generate/target-production-rate";
import { ignoredLcmItemsOf } from "../plan/allocation/composition";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";

/** One item that an inserter carries, with the ticks of its swing as they are planned */
export interface InserterItem {
    /** The item as a text (`itemKey`) */
    readonly key: string;
    readonly item: ItemRef;
    readonly hand: number;
    pickup: number;
    readonly drop: number;
    cycle: number;
    /** The keys of the nodes that it takes the item from and brings it to */
    readonly from: string;
    readonly from_lanes: readonly string[];
    readonly to: string;
    readonly lands_in: InserterLandsIn | null;
}

export interface ModelInserter {
    readonly id: string;
    /** In the order in which the inserter looks for them */
    readonly items: InserterItem[];
    /** The nodes of the first item */
    readonly source: PlannerNode;
    readonly sink: PlannerNode;
    readonly config: InserterConfig;
    readonly rotation_ticks: number;
    readonly wait_for_full_hand: boolean;
}

/** A machine or drill that puts a result into its target without an inserter */
export interface ModelPlacement {
    readonly placer: string;
    readonly item: string;
    readonly to: string;
    /** The amount from which it places no more into a machine, null for another target */
    readonly stop: number | null;
    readonly lands_in: PlacementLandsIn | null;
}

export interface BuildModel {
    readonly facts: PlannerFacts;
    readonly nodes: ReadonlyMap<string, PlannerNode>;
    readonly inserters: readonly ModelInserter[];
    readonly placements: readonly ModelPlacement[];
}

/** The counts of an output cycle, by the id of the inserter or drill and then by item: hands, or a drill's units of 16 items. They can be fractions. */
export type TransfersByItem = Map<string, Map<string, Fraction>>;

interface BuildFlows {
    /** The ticks of one output cycle */
    readonly ticks: Fraction;
    /** The output cycles until every inserter has made whole hands */
    readonly cycles: number;
    readonly hands: TransfersByItem;
}

/** An item with its quality as a text, to compare items and to use them as keys of a map */
export function itemKey(item: ItemRef): string {
    return `${item.name}|${item.quality ?? "normal"}`;
}

/** The main product of a machine, or its first result where none is marked */
export function mainResultOf(machine: MachineNode): YieldFacts["results"][number] {
    return machine.yield.results.find(result => result.main) ?? machine.yield.results[0];
}

/** Exact for the speed that the machine has: a speed with float noise, as the game gives it, keeps its noise */
export function ticksPerCraftOf({ production }: Pick<MachineNode, "production">): Fraction {
    return fraction(60).divide(fractionOf(production.crafts_per_second));
}

/** The plan of an output cycle that has one swing of the output inserter, and the rate that it is made for */
export function singleSwingPlanOf(config: Config): { plan: OutputCyclePlan; target: TargetProductionRate } {
    const single = withInternalTerminalSwingCount(config, 1);
    const target = TargetProductionRate.fromConfig(single.setpoint);
    return { plan: OutputCyclePlan.create(target, createEntityRegistryFromConfig(single), single, fraction(1), single.overrides), target };
}

/** What a build moves in one output cycle that has one swing of the output inserter */
export function flowsOf(config: Config): BuildFlows {
    const { plan, target } = singleSwingPlanOf(config);
    const ignored = ignoredLcmItemsOf(plan);
    const cycles = EntityTransferCountMap.lcm(plan.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
    const ticks = composedPeriod(plan.total_duration_ticks, 1, target.exact_setpoint);

    const hands: TransfersByItem = new Map();
    for (const [id, { item_transfers }] of plan.entity_transfer_map) {
        const items = new Map<string, Fraction>();
        for (const { item_name, transfer_count } of item_transfers) {
            const key = itemKey(item_name);
            items.set(key, transfer_count.add(items.get(key) ?? 0));
        }
        hands.set(id.id, items);
    }
    return { ticks, cycles, hands };
}

/** The items of each inserter, in the order of the config and of the facts */
function carriedItemsOf(config: Config, facts: PlannerFacts) {
    const carried = new Map<string, Pick<ModelInserter, "id" | "items" | "config" | "rotation_ticks" | "wait_for_full_hand">>();
    for (const edge of facts.edges) {
        if (edge.via !== "inserter") continue;
        const inserter = carried.get(edge.entity) ?? {
            id: edge.entity,
            items: [],
            config: config.inserters.find((it, index) => `inserter:${it.id ?? index + 1}` === edge.entity)!,
            rotation_ticks: edge.rotation_ticks,
            wait_for_full_hand: edge.hand.wait_for_full_hand,
        };
        inserter.items.push({
            key: itemKey(edge.item), item: edge.item, hand: edge.hand.by_item,
            pickup: edge.planned.pickup, drop: edge.planned.drop, cycle: edge.planned.cycle,
            from: edge.from, from_lanes: edge.from_lanes, to: edge.to, lands_in: edge.lands_in,
        });
        carried.set(edge.entity, inserter);
    }
    return carried;
}

/** On a belt with stacked items an inserter picks up one stack a tick, so its pickup and its swing take fewer ticks */
function shortenStackedPickup(items: readonly InserterItem[], stack: number): void {
    for (const item of items) {
        const pickup = Math.min(item.pickup, Math.max(1, Math.ceil(item.hand / stack)));
        item.cycle -= item.pickup - pickup;
        item.pickup = pickup;
    }
}

/**
 * Puts the items of an inserter into the order in which it looks for them: out of a container from the end of the
 * inventory, where the item with the highest rank lies, and from a belt first the items of the lane that is nearest.
 */
function sortByPickupOrder(items: InserterItem[], source: PlannerNode, near_lane: number | undefined, nodes: ReadonlyMap<string, PlannerNode>): void {
    if (items.length <= 1) return;
    const rankOf = (item: InserterItem) => FactorioDataService.itemInventoryRankOrThrow(item.item);
    if (source.kind === "container") items.sort((a, b) => rankOf(b) - rankOf(a));
    if (near_lane === undefined) return;
    const isNear = (item: InserterItem) => {
        const node = nodes.get(item.from);
        return Number(node?.kind === "lane" && node.lane.lane === near_lane);
    };
    items.sort((a, b) => isNear(b) - isNear(a));
}

/** The build as the walk and the clock parts read it: its nodes, its inserters and what is placed without an inserter */
export function modelOf(config: Config): BuildModel {
    const facts = toPlannerFacts(config);
    const nodes = new Map(facts.nodes.map(node => [node.key, node]));
    const inserters: ModelInserter[] = [];
    for (const carried of carriedItemsOf(config, facts).values()) {
        const { items } = carried;
        const source = nodes.get(items[0].from)!, sink = nodes.get(items[0].to)!;
        if (source.kind === "lane" && source.lane.stack) shortenStackedPickup(items, source.lane.stack);
        const from = carried.config.source;
        sortByPickupOrder(items, source, "near_lane" in from ? from.near_lane : undefined, nodes);
        inserters.push({ ...carried, source, sink });
    }
    const placements = facts.edges.filter(edge => edge.via === "placement").map(edge => ({
        placer: edge.entity, item: itemKey(edge.item), to: edge.to, stop: edge.into_machine_stop, lands_in: edge.lands_in,
    }));
    return { facts, nodes, inserters, placements };
}

/** Chosen: the most nodes that `balance` follows from a container towards the sources */
const MAX_BALANCE_DEPTH = 20;

/**
 * Scales the hands, in place, so that every container and every machine gets as much of each item as is taken from it. It
 * begins at the containers and goes against the flow. Machines that make their own ingredients are left out, since their
 * demand depends on itself. Returns a line for each supply that it changed.
 */
export function balance(model: Pick<BuildModel, "nodes" | "inserters">, hands: TransfersByItem): string[] {
    const inserters = model.inserters.filter(it => hands.has(it.id));
    const changes: string[] = [];

    const amountAt = (end: "from" | "to", node: string, key: string) => inserters.reduce((total, { id, items }) =>
        items.filter(item => item[end] === node && item.key === key).reduce((sum, item) => sum.add(hands.get(id)!.get(key)?.multiply(item.hand) ?? 0), total), fraction(0));

    /** What a node has to get of each item, null where nothing has to come */
    const neededBy = (node: PlannerNode): Map<string, Fraction> | null => {
        const needed = new Map<string, Fraction>();
        if (node.kind === "container") {
            if (node.storage?.constant_supply) return null;
            for (const { items } of inserters) {
                for (const item of items) if (item.from === node.key) needed.set(item.key, amountAt("from", node.key, item.key));
            }
        } else if (node.kind === "machine") {
            const main = mainResultOf(node);
            const crafts = amountAt("from", node.key, itemKey(main.item)).divide(fractionOf(main.per_craft));
            if (crafts.compare(0) <= 0) return null;
            for (const input of node.production.inputs) needed.set(itemKey(input.item), crafts.multiply(input.per_craft));
        }
        return needed;
    };

    const visit = (key: string, depth: number): void => {
        const node = model.nodes.get(key);
        if (!node || depth > MAX_BALANCE_DEPTH || (node.kind === "machine" && node.loop?.looping_ingredients?.length > 0)) return;
        for (const [item_key, needed] of neededBy(node) ?? []) {
            const brought = amountAt("to", key, item_key);
            if (brought.compare(0) <= 0 || brought.compare(needed) === 0) continue;
            const scale = needed.divide(brought);
            for (const { id, items } of inserters) {
                for (const item of items) {
                    if (item.to !== key || item.key !== item_key) continue;
                    const by_item = hands.get(id)!;
                    by_item.set(item_key, by_item.get(item_key)!.multiply(scale));
                }
            }
            changes.push(`${key} ${item_key} x${+scale.toDecimal().toFixed(3)}`);
            for (const { items } of inserters) {
                if (items.some(item => item.to === key && item.key === item_key)) visit(items[0].from, depth + 1);
            }
        }
    };

    for (const node of model.nodes.values()) if (node.kind === "container") visit(node.key, 0);
    return changes;
}
