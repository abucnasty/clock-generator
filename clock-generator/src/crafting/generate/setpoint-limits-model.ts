import { pushTo } from "../../common/group-by";
import { ItemMap, sameItem, sameRecipe, type ItemRef, type RecipeRef } from "../../data/item-ref";
import type { Config } from "../../config/schema";
import type { MachineNode, PlannerNode } from "../../data-types/planner-facts";
import {
    destroyersOf,
    exact,
    isConstantSupplyOf,
    nodeKeyOf,
    spoilsInto,
    takesPerCraft,
    yieldsOf,
    type BuildView,
    type ProducerNode,
} from "../plan/feasibility/demand";
import { numberOf } from "../plan/feasibility/traps";

export interface ProducerInfo {
    readonly key: string;
    readonly kind: "machine" | "drill";
    readonly id: number;
    readonly node: ProducerNode;
    readonly main_item: ItemRef;
    readonly cap_crafts: number;
    readonly capacity_per_second: number;
    readonly yields: ReadonlyMap<string, { readonly item: ItemRef; readonly per_craft: number }>;
    readonly takes: ReadonlyMap<string, { readonly item: ItemRef; readonly per_craft: number }>;
}

/** Target weight for a producer: `coeff_per_target * T` of `item` (or net crafts for fluid/destroyed). */
export interface TargetRequirement {
    readonly kind: "made" | "fluid" | "destroyed";
    readonly item: ItemRef;
    readonly coeff_per_target: number;
    /** Target items produced (or net-destroyed) per craft of this producer, used for free-share solves. */
    readonly per_craft: number;
}

/** Transport graph for one item: directed links, producer reachability, outside supply, and bounded lane supplies. */
export interface ItemTransport {
    readonly item: ItemRef;
    readonly in_links: ReadonlyMap<string, readonly string[]>;
    readonly out_links: ReadonlyMap<string, readonly string[]>;
    readonly outside: ReadonlySet<string>;
    readonly reachable_from_producer: ReadonlySet<string>;
    /** Bounded per-copy outside supply rates stated on internal belt hubs for this item. */
    readonly stated_supply: ReadonlyMap<string, number>;
}

export const itemKey = (item: ItemRef): string => `${item.name}\0${item.quality}`;

export function producersOf(view: BuildView): ProducerInfo[] {
    const producers: ProducerInfo[] = [];
    for (const node of view.facts.nodes) {
        if (node.kind !== "machine" && node.kind !== "drill") continue;
        const main = node.yield.results.find(r => r.main) ?? node.yield.results[0];
        if (main === undefined) continue;
        const cap_crafts = exact(node.production.crafts_per_second).toDecimal();
        if (!(cap_crafts > 0) || !Number.isFinite(cap_crafts)) continue;
        const yields = new Map<string, { item: ItemRef; per_craft: number }>();
        for (const [item, amount] of yieldsOf(node)) {
            yields.set(itemKey(item), { item, per_craft: amount.toDecimal() });
        }
        const takes = new Map<string, { item: ItemRef; per_craft: number }>();
        for (const [item, amount] of takesPerCraft(view, node)) {
            takes.set(itemKey(item), { item, per_craft: amount.toDecimal() });
        }
        producers.push({
            key: node.key,
            kind: node.kind,
            id: numberOf(node.key),
            node,
            main_item: main.item,
            cap_crafts,
            capacity_per_second: exact(main.per_second).toDecimal(),
            yields,
            takes,
        });
    }
    return producers;
}

export function targetRequirementsOf(config: Config, view: BuildView): Map<string, TargetRequirement> {
    const reqs = new Map<string, TargetRequirement>();
    const target = view.facts.target;
    const machines = view.facts.nodes.filter((n): n is MachineNode => n.kind === "machine");

    if (target.counts === "destroyed") {
        const destroyers = destroyersOf(view)
            .map(d => ({ d, net: d.uses.subtract(d.gives_back).toDecimal(), hand: d.edges[0]?.hand ?? 1 }))
            .filter(({ net }) => net > 0);
        if (destroyers.length === 0) return reqs;
        const total_hand = destroyers.reduce((sum, it) => sum + it.hand, 0);
        for (const { d, net, hand } of destroyers) {
            reqs.set(d.member.key, { kind: "destroyed", item: target.item, coeff_per_target: (hand / total_hand) / net, per_craft: net });
        }
        return reqs;
    }

    const fluid_makers = machines.filter(m => {
        const main = m.yield.results.find(r => r.main) ?? m.yield.results[0];
        return main !== undefined && main.product_kind === "fluid" && sameItem(main.item, target.item) && main.expected_per_craft > 0;
    });
    if (fluid_makers.length > 0) {
        const total_yield = fluid_makers.reduce((sum, m) => sum + (m.yield.results.find(r => r.main) ?? m.yield.results[0]).expected_per_craft, 0);
        if (total_yield > 0) {
            for (const m of fluid_makers) {
                const main = m.yield.results.find(r => r.main) ?? m.yield.results[0];
                reqs.set(m.key, { kind: "fluid", item: target.item, coeff_per_target: 1 / total_yield, per_craft: main.expected_per_craft });
            }
        }
        return reqs;
    }

    const output_machines = machines.filter(m => {
        const main = m.yield.results.find(r => r.main) ?? m.yield.results[0];
        return main !== undefined && sameItem(main.item, target.item) && main.expected_per_craft > 0;
    });
    if (output_machines.length === 0) return reqs;

    const recipe_by_machine = new Map<number, RecipeRef>(config.machines.map(m => [m.id, m.recipe]));
    const groups: { recipe: RecipeRef; members: { node: MachineNode; rate: number; per_craft: number }[] }[] = [];
    for (const m of output_machines) {
        const recipe = recipe_by_machine.get(numberOf(m.key));
        if (recipe === undefined) continue;
        const main = m.yield.results.find(r => r.main) ?? m.yield.results[0];
        const rate = exact(main.per_second).toDecimal();
        const existing = groups.find(g => sameRecipe(g.recipe, recipe));
        if (existing) existing.members.push({ node: m, rate, per_craft: main.expected_per_craft });
        else groups.push({ recipe, members: [{ node: m, rate, per_craft: main.expected_per_craft }] });
    }

    const total_count = groups.reduce((sum, g) => sum + g.members.length, 0);
    if (total_count === 0) return reqs;

    for (const group of groups) {
        const group_rate = group.members.reduce((sum, m) => sum + m.rate, 0);
        const group_share = group.members.length / total_count;
        for (const { node, rate, per_craft } of group.members) {
            const weight = group_rate > 0 ? group_share * (rate / group_rate) : 1 / total_count;
            reqs.set(node.key, { kind: "made", item: target.item, coeff_per_target: weight, per_craft });
        }
    }
    return reqs;
}

/** Fixed export demands per (belt entity key, item), matching demand.ts `skeletonsOf`. */
export function exportDemandsOf(view: BuildView): { readonly belt: string; readonly item: ItemRef; readonly amount: number }[] {
    const { facts, carrying } = view;
    const target = facts.target;
    const outputs = new Set(target.counts === "made"
        ? carrying.filter(edge => edge.terminal !== null && edge.terminal !== "destroyed" && sameItem(edge.item, target.item)).map(edge => edge.entity)
        : []);
    const fillsBelt = (belt: string, item: ItemRef) => facts.edges.filter(edge => edge.via === "inserter"
        && view.node.get(edge.to)?.kind === "lane" && view.node.get(edge.to)?.entity === belt
        && edge.hand.items.some(entry => sameItem(entry, item))).map(edge => edge.entity);
    const per_belt = new Map<string, ItemMap<number>>();
    for (const node of facts.nodes) {
        if (node.kind !== "lane" || node.lane.item === null || !(node.lane.export_per_second !== null && node.lane.export_per_second > 0)) continue;
        const items = per_belt.get(node.entity) ?? new ItemMap<number>();
        items.set(node.lane.item, (items.get(node.lane.item) ?? 0) + node.lane.export_per_second);
        per_belt.set(node.entity, items);
    }
    const result: { belt: string; item: ItemRef; amount: number }[] = [];
    for (const [belt, items] of per_belt) {
        for (const [item, amount] of items) {
            if (target.counts === "made" && sameItem(item, target.item)) continue;
            if (fillsBelt(belt, item).some(entity => outputs.has(entity))) continue;
            result.push({ belt, item, amount });
        }
    }
    return result;
}

function statedBeltSupplyOf(config: Config, belt_key: string, item: ItemRef, copies: number): { unlimited: boolean; rate_per_copy: number } {
    const belt_id = numberOf(belt_key);
    const belt = config.belts.find(b => b.id === belt_id);
    if (belt === undefined) return { unlimited: false, rate_per_copy: 0 };
    const has_front_end = config.inserters.some(ins => ins.source.type === "belt" && ins.source.id === belt_id && ins.source.front_end_supply !== undefined);
    let unlimited = false;
    let rate_per_copy = 0;
    for (const lane of belt.lanes) {
        if (!sameItem(lane.ingredient, item)) continue;
        const is_export = "consumption_per_second" in lane && lane.consumption_per_second !== undefined && lane.consumption_per_second > 0;
        if (is_export) continue;
        if (lane.supply_rate !== undefined && lane.supply_rate > 0) {
            rate_per_copy += lane.sharing === "per_copy" ? lane.supply_rate : lane.supply_rate / copies;
        } else if (lane.lane_end?.kind === "infinite" || lane.lane_end?.kind === "unknown" || has_front_end) {
            unlimited = true;
        }
    }
    return { unlimited, rate_per_copy };
}

function transportVertexOf(view: BuildView, vertex: string): string {
    const node = view.node.get(nodeKeyOf(vertex));
    if (node === undefined) return vertex;
    return node.kind === "lane" ? node.entity : vertex;
}

export function buildItemTransport(
    config: Config,
    view: BuildView,
    item: ItemRef,
    copies: number,
    producer_keys: ReadonlySet<string>,
    splitter_feeders: ReadonlyMap<string, readonly string[]>,
    edge_by_entity_item: ReadonlyMap<string, readonly { readonly from: string; readonly to: string }[]>,
): ItemTransport {
    const in_map = new Map<string, Set<string>>();
    const out_map = new Map<string, Set<string>>();
    const addLink = (u: string, v: string) => {
        if (u === v && !producer_keys.has(u)) return;
        let out_set = out_map.get(u);
        if (!out_set) { out_set = new Set(); out_map.set(u, out_set); }
        out_set.add(v);
        let in_set = in_map.get(v);
        if (!in_set) { in_set = new Set(); in_map.set(v, in_set); }
        in_set.add(u);
    };

    const transport_vertices = new Set<string>();
    const lane_nodes_by_belt = new Map<string, PlannerNode[]>();
    for (const node of view.facts.nodes) {
        if (node.kind === "lane") pushTo(lane_nodes_by_belt, node.entity, node);
    }

    for (const edge of view.carrying) {
        if (!sameItem(edge.item, item) || edge.terminal === "storage") continue;
        const v = transportVertexOf(view, edge.to);
        if (!producer_keys.has(v)) transport_vertices.add(v);
        const feeders = splitter_feeders.get(`${edge.entity}\0${itemKey(item)}`);
        for (const from_port of edge.from_ports) {
            const u = transportVertexOf(view, from_port);
            if (!producer_keys.has(u)) transport_vertices.add(u);
            addLink(u, v);
            if (feeders) {
                for (const feeder of feeders) {
                    for (const fe of edge_by_entity_item.get(`${feeder}\0${itemKey(item)}`) ?? []) {
                        const u_f = transportVertexOf(view, fe.to);
                        if (!producer_keys.has(u_f)) transport_vertices.add(u_f);
                        addLink(u_f, u);
                    }
                }
            }
        }
    }

    const reachable_from_producer = new Set<string>(producer_keys);
    const prod_queue = [...producer_keys];
    for (let head = 0; head < prod_queue.length; head++) {
        for (const v of out_map.get(prod_queue[head]) ?? []) {
            if (producer_keys.has(v) || reachable_from_producer.has(v)) continue;
            reachable_from_producer.add(v);
            prod_queue.push(v);
        }
    }

    const outside = new Set<string>();
    const stated_supply = new Map<string, number>();
    const out_queue: string[] = [];
    const markOutside = (v: string) => {
        if (outside.has(v)) return;
        outside.add(v);
        out_queue.push(v);
    };

    for (const v of transport_vertices) {
        const node = view.node.get(nodeKeyOf(v));
        const has_in = (in_map.get(v)?.size ?? 0) > 0;
        if (!reachable_from_producer.has(v) || !has_in) {
            markOutside(v);
            continue;
        }
        if (node === undefined) {
            const lanes = lane_nodes_by_belt.get(v) ?? [];
            if (lanes.some(lane => spoilsInto(lane, item))) {
                markOutside(v);
                continue;
            }
            const stated = statedBeltSupplyOf(config, v, item, copies);
            if (stated.unlimited) markOutside(v);
            else if (stated.rate_per_copy > 0) stated_supply.set(v, stated.rate_per_copy);
            continue;
        }
        if (isConstantSupplyOf(node, item) || spoilsInto(node, item)) markOutside(v);
    }

    for (let head = 0; head < out_queue.length; head++) {
        for (const v of out_map.get(out_queue[head]) ?? []) {
            if (!producer_keys.has(v)) markOutside(v);
        }
    }

    return {
        item,
        in_links: new Map([...in_map].map(([k, set]) => [k, [...set].sort()])),
        out_links: new Map([...out_map].map(([k, set]) => [k, [...set].sort()])),
        outside,
        reachable_from_producer,
        stated_supply,
    };
}
