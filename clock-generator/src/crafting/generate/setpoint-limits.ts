import { ConnectedComponents } from "../../common/connected-components";
import { pushTo } from "../../common/group-by";
import { sameItem, type ItemRef } from "../../data/item-ref";
import { isPositiveRate } from "../../config/setpoint-rate";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import { validateCopies } from "../../config/copies-validator";
import { assertInserterCoverage } from "../../config/inserter-coverage-validator";
import { assertRecipesKnown } from "../../config/unknown-recipe";
import type { Config } from "../../config/schema";
import { Entity } from "../../entities";
import { decimalOf } from "../../entities/traits/ratio";
import { handOfItem, traitsOf, traitsOfMachine } from "../../entities/traits/traits-of";
import { graphOf } from "../plan/feasibility/assert-feasible";
import { buildViewOf, exact, spoilsInto } from "../plan/feasibility/demand";
import { numberOf } from "../plan/feasibility/traps";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan, plannedMadeOf } from "../sequence/cycle/output-cycle";
import { solveBoundedLp, type LinearRow } from "./bounded-lp";
import {
    buildItemTransport,
    exportDemandsOf,
    itemKey,
    producersOf,
    targetRequirementsOf,
    type ItemTransport,
    type ProducerInfo,
    type TargetRequirement,
} from "./setpoint-limits-model";
import { TargetProductionRate } from "./target-production-rate";

/** Relative margin so a machine at exactly 100% is not marked. */
const RELATIVE_MARGIN = 1e-9;
const DUAL_REL_TOL = 1e-9;

export interface SetpointLimitProducer {
    readonly kind: "machine" | "drill";
    readonly id: number;
    /** Limiting recipe result (main product or by-product), or mined item for a drill. */
    readonly item: ItemRef;
    /** Maximum rate of `item` for one copy (items/second). */
    readonly capacity_per_second: number;
    /** Planned rate of `item` at the asked setpoint for one copy, or null if unavailable. */
    readonly planned_per_second: number | null;
    /** Planned share of capacity (`planned / capacity`) for `item`, or null if unavailable. */
    readonly planned_share: number | null;
    /** Highest setpoint (for all copies together) that this producer's limiting pool can reach. */
    readonly highest_setpoint: number;
    /** Belt IDs filled by the build on this limiting pool's path without a stated outside supply. */
    readonly assumed_internal_belts: readonly number[];
}

export interface SetpointLimitPool {
    /** Highest setpoint (for all copies together) that this pool can reach. */
    readonly highest_setpoint: number;
    readonly pool: readonly { readonly kind: "machine" | "drill"; readonly id: number }[];
    readonly marked: readonly SetpointLimitProducer[];
    /** Belt IDs filled by the build on this pool's path without a stated outside supply. */
    readonly assumed_internal_belts: readonly number[];
}

export interface SetpointLimits {
    /** Marked machines and drills that limit the setpoint, in config order. */
    readonly limited: readonly SetpointLimitProducer[];
    /** Limiting pools in ascending order of highest setpoint. */
    readonly pools: readonly SetpointLimitPool[];
    /** Lowest highest setpoint across all limiting pools (all copies together), or null when none limits the setpoint. */
    readonly highest_setpoint: number | null;
    /** Highest setpoint (all copies together) with free target-machine shares, or null when unbounded/not needed. */
    readonly free_share_highest_setpoint: number | null;
    /** False when even uneven target shares cannot hold the asked setpoint ("No clock can hold this setpoint."). */
    readonly uneven_shares_can_hold: boolean;
}

const EMPTY_LIMITS: SetpointLimits = {
    limited: [],
    pools: [],
    highest_setpoint: null,
    free_share_highest_setpoint: null,
    uneven_shares_can_hold: true,
};

interface PlannedRate {
    readonly item: ItemRef;
    readonly capacity: number;
    readonly rate: number;
    readonly share: number;
}

/**
 * Planned rates and capacity shares for machines and drills from `OutputCyclePlan.forRates` (same accounting as
 * `computeMachineTargetRates`, without the feasibility guard so setpoints above capacity still yield exact shares).
 * Counts every recipe result so by-product-driven machines report their limiting result's rate and share.
 */
function plannedRatesOf(config: Config): Map<string, PlannedRate> | null {
    try {
        assertRecipesKnown(config);
        assertOutputTransferGenerationSupported(config);
        validateCopies(config);
        assertInserterCoverage(config);
        const registry = createEntityRegistryFromConfig(config);
        const target = TargetProductionRate.fromConfig(config.setpoint);
        const cycle = OutputCyclePlan.forRates(target, registry, config);
        const seconds = cycle.total_duration_ticks.divide(60);
        const seconds_num = seconds.toDecimal();
        const traits = traitsOf(config);
        const machines = registry.getAll().filter(Entity.isMachine).map(machine => ({
            id: machine.entity_id,
            traits: traitsOfMachine(traits, machine.entity_id.id),
        }));
        type PlannedMachine = typeof machines[number];
        const machine_by_id = new Map(machines.map(machine => [machine.id.id, machine]));
        const taken_by_item = new Map<string, Map<string, number>>();
        const addTaken = (machine_id: string, item: ItemRef, rate: number) => {
            let map = taken_by_item.get(machine_id);
            if (!map) { map = new Map(); taken_by_item.set(machine_id, map); }
            const k = itemKey(item);
            map.set(k, (map.get(k) ?? 0) + rate);
        };
        const getTaken = (machine_id: string, item: ItemRef): number =>
            taken_by_item.get(machine_id)?.get(itemKey(item)) ?? 0;

        for (const machine of machines) {
            for (const product of machine.traits.yield.results) {
                if (product.product_kind === "fluid" && sameItem(product.item, target.machine_production_rate.item)) {
                    addTaken(machine.id.id, product.item, product.expected_per_craft / seconds_num);
                }
            }
        }
        const placing = new Map<string, PlannedMachine[]>();
        for (const machine of machines) {
            const placed_into = machine.traits.placement?.target ?? null;
            if (placed_into !== null) pushTo(placing, placed_into, machine);
        }
        const planned_made = plannedMadeOf(cycle);
        const shared = new Set<string>();
        for (const [container, placers] of placing) {
            if (planned_made === undefined || placers.length < 2 || machine_by_id.has(container)) continue;
            shared.add(container);
            for (const placer of placers) {
                const main = placer.traits.yield.results[0];
                addTaken(placer.id.id, main.item, planned_made.get(placer.id.id)?.divide(seconds).toDecimal() ?? 0);
            }
        }
        const result = new Map<string, PlannedRate>();
        for (const transfer of cycle.entity_transfer_map.values()) {
            if (Entity.isDrill(transfer.entity)) {
                const id = transfer.entity.entity_id.id;
                const drill_traits = traits[id];
                if (drill_traits?.kind !== "drill") continue;
                const main = drill_traits.yield.results[0];
                const capacity = decimalOf(main.per_second);
                if (!(capacity > 0)) continue;
                const rate = transfer.total_transfer_count.toDecimal() * transfer.items_per_count / seconds_num;
                if (Number.isFinite(rate) && rate >= 0) {
                    result.set(id, { item: main.item, capacity, rate, share: rate / capacity });
                }
                continue;
            }
            if (!Entity.isInserter(transfer.entity)) continue;
            const from = registry.getEntityByIdOrThrow(transfer.entity.source.entity_id);
            const source = Entity.isMachine(from) ? machine_by_id.get(from.entity_id.id) : placing.get(from.entity_id.id)?.at(-1);
            if (source === undefined || shared.has(from.entity_id.id)) continue;
            for (const product of transfer.item_transfers) {
                const matched = source.traits.yield.results.find(r => sameItem(r.item, product.item_name));
                if (!matched) continue;
                const rate = product.transfer_count.multiply(handOfItem(traits, transfer.entity.entity_id.id, matched.item))
                    .divide(seconds).toDecimal();
                addTaken(source.id.id, matched.item, rate);
            }
        }
        const craftsRequiredOf = (machine: PlannedMachine): number => {
            let max_crafts = 0;
            for (const r of machine.traits.yield.results) {
                if (!(r.expected_per_craft > 0)) continue;
                const crafts = getTaken(machine.id.id, r.item) / r.expected_per_craft;
                if (crafts > max_crafts) max_crafts = crafts;
            }
            return max_crafts;
        };
        const counted = new Set<string>();
        const countPlaced = (machine: PlannedMachine): void => {
            if (counted.has(machine.id.id)) return;
            counted.add(machine.id.id);
            const placement = machine.traits.placement;
            const sink = placement?.target == null ? undefined : machine_by_id.get(placement.target);
            if (!sink) return;
            countPlaced(sink);
            const sink_crafts = craftsRequiredOf(sink);
            for (let i = 0; i < placement!.per_result.length; i++) {
                if (placement!.per_result[i].lands_in !== "ingredients") continue;
                const output = machine.traits.yield.results[i];
                const needed = sink.traits.production.inputs.find(input => sameItem(input.item, output.item))?.per_craft;
                if (needed === undefined) continue;
                addTaken(machine.id.id, output.item, sink_crafts * needed);
            }
        };
        machines.forEach(countPlaced);
        for (const machine of machines) {
            let best: PlannedRate | null = null;
            for (const r of machine.traits.yield.results) {
                const capacity = decimalOf(r.per_second);
                const rate = getTaken(machine.id.id, r.item);
                if (!Number.isFinite(rate) || rate < 0 || !(capacity > 0)) continue;
                const share = rate / capacity;
                if (best === null || share > best.share + 1e-12) {
                    best = { item: r.item, capacity, rate, share };
                }
            }
            if (best !== null) result.set(machine.id.id, best);
        }
        return result;
    } catch {
        return null;
    }
}

interface MergedGroup {
    readonly members: ProducerInfo[];
    readonly rep: ProducerInfo;
    readonly cap_crafts: number;
    readonly target_req: TargetRequirement | null;
}

/**
 * Computes which machines and drills limit the build's setpoint under the engine's target output shares
 * (`recipeSharesOf`) and the build's transport graph. Solves one bounded LP per target-bearing component,
 * lifting each tight pool's speed bounds until the asked setpoint fits.
 *
 * Returns empty limits (never throws) when the graph cannot be built, the setpoint is not positive, the solver
 * hits its step bound, or nothing bounds the setpoint.
 */
export function setpointLimitsOf(config: Config): SetpointLimits {
    if (!isPositiveRate(config.setpoint.items_per_second) || !Number.isInteger(config.setpoint.copies) || config.setpoint.copies <= 0) {
        return EMPTY_LIMITS;
    }
    const built = graphOf(config);
    if (built === null) return EMPTY_LIMITS;
    const view = buildViewOf(built.facts, built.graph);
    const copies = built.facts.target.copies;
    const asked_per_copy = exact(built.facts.target.per_copy).toDecimal();
    if (!(asked_per_copy > 0) || !Number.isFinite(asked_per_copy)) return EMPTY_LIMITS;

    const target_reqs = targetRequirementsOf(config, view);
    if (target_reqs.size === 0) return EMPTY_LIMITS;

    const producers = producersOf(view);
    if (producers.length === 0) return EMPTY_LIMITS;
    const producer_by_key = new Map(producers.map(p => [p.key, p]));

    const splitter_feeders = new Map<string, readonly string[]>();
    for (const edge of built.facts.edges) {
        if (edge.via === "inserter" && edge.splitter_feeders && edge.splitter_feeders.length > 0) {
            splitter_feeders.set(`${edge.entity}\0${itemKey(edge.item)}`, edge.splitter_feeders);
        }
    }
    const edge_by_entity_item = new Map<string, { from: string; to: string }[]>();
    for (const edge of view.carrying) {
        if (edge.terminal === "storage") continue;
        const k = `${edge.entity}\0${itemKey(edge.item)}`;
        for (const from_port of edge.from_ports) pushTo(edge_by_entity_item, k, { from: from_port, to: edge.to });
    }

    const export_demands = exportDemandsOf(view);
    const needed_items = new Map<string, ItemRef>();
    for (const p of producers) {
        for (const [k, { item }] of p.takes) needed_items.set(k, item);
    }
    for (const exp of export_demands) needed_items.set(itemKey(exp.item), exp.item);

    const transport_by_item = new Map<string, ItemTransport>();
    for (const [k, item] of needed_items) {
        const item_producers = new Set(producers.filter(p => p.yields.has(k)).map(p => p.key));
        transport_by_item.set(k, buildItemTransport(config, view, item, copies, item_producers, splitter_feeders, edge_by_entity_item));
    }

    const constrained_takes = new Map<string, Map<string, { per_craft: number; sources: readonly string[] }>>();
    const active_hubs = new Map<string, Set<string>>();
    const producer_out_targets = new Map<string, Map<string, Set<string>>>();

    const addProducerOut = (producer: string, k: string, sink: string) => {
        let p_map = producer_out_targets.get(producer);
        if (!p_map) { p_map = new Map(); producer_out_targets.set(producer, p_map); }
        let sinks = p_map.get(k);
        if (!sinks) { sinks = new Set(); p_map.set(k, sinks); }
        sinks.add(sink);
    };

    const markActiveHub = (k: string, hub: string, transport: ItemTransport) => {
        let set = active_hubs.get(k);
        if (!set) { set = new Set(); active_hubs.set(k, set); }
        if (set.has(hub)) return;
        set.add(hub);
        for (const u of transport.in_links.get(hub) ?? []) {
            if (producer_by_key.has(u)) addProducerOut(u, k, hub);
            else if (!transport.outside.has(u) && transport.reachable_from_producer.has(u)) markActiveHub(k, u, transport);
        }
    };

    for (const p of producers) {
        const p_takes = new Map<string, { per_craft: number; sources: readonly string[] }>();
        for (const [k, { item, per_craft }] of p.takes) {
            if (spoilsInto(p.node, item)) continue;
            const transport = transport_by_item.get(k)!;
            const incoming = transport.in_links.get(p.key) ?? [];
            if (incoming.length === 0) continue;
            if (incoming.some(u => transport.outside.has(u) || !transport.reachable_from_producer.has(u))) continue;
            p_takes.set(k, { per_craft, sources: incoming });
            for (const u of incoming) {
                if (producer_by_key.has(u)) addProducerOut(u, k, p.key);
                else markActiveHub(k, u, transport);
            }
        }
        constrained_takes.set(p.key, p_takes);
    }

    const export_by_hub = new Map<string, number>();
    for (const exp of export_demands) {
        const k = itemKey(exp.item);
        const transport = transport_by_item.get(k);
        if (!transport || transport.outside.has(exp.belt) || !transport.reachable_from_producer.has(exp.belt)) continue;
        markActiveHub(k, exp.belt, transport);
        const key = `${k}\0${exp.belt}`;
        export_by_hub.set(key, (export_by_hub.get(key) ?? 0) + exp.amount);
    }

    // Exact equivalence merging of producers with identical LP columns
    const raw_groups: ProducerInfo[][] = [];
    const group_by_sig = new Map<string, number>();
    const group_of_producer = new Map<string, number>();

    for (const p of producers) {
        const req = target_reqs.get(p.key) ?? null;
        const p_takes = constrained_takes.get(p.key)!;
        const p_outs = producer_out_targets.get(p.key);
        const direct_in = [...p_takes.values()].some(({ sources }) => sources.some(s => producer_by_key.has(s)));
        const direct_out = p_outs !== undefined && [...p_outs.values()].some(sinks => [...sinks].some(s => producer_by_key.has(s)));

        let sig: string | null = null;
        if (!direct_in && !direct_out) {
            const yield_sig = [...p.yields.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}:${v.per_craft}`).join(",");
            const take_sig = [...p_takes.entries()].sort(([a], [b]) => a < b ? -1 : 1)
                .map(([k, v]) => `${k}:${v.per_craft}:${v.sources.join("+")}`).join(",");
            const out_sig = p_outs === undefined ? "" : [...p_outs.entries()].sort(([a], [b]) => a < b ? -1 : 1)
                .map(([k, sinks]) => `${k}:${[...sinks].sort().join("+")}`).join(",");
            const req_sig = req === null ? "none" : `${req.kind}:${itemKey(req.item)}:${(req.coeff_per_target / p.cap_crafts).toPrecision(12)}`;
            sig = `${p.kind}|${yield_sig}|${take_sig}|${out_sig}|${req_sig}`;
        }

        const existing = sig !== null ? group_by_sig.get(sig) : undefined;
        if (existing !== undefined) {
            raw_groups[existing].push(p);
            group_of_producer.set(p.key, existing);
        } else {
            const idx = raw_groups.length;
            raw_groups.push([p]);
            if (sig !== null) group_by_sig.set(sig, idx);
            group_of_producer.set(p.key, idx);
        }
    }

    const groups: MergedGroup[] = raw_groups.map(members => {
        const rep = members[0];
        const first_req = target_reqs.get(rep.key) ?? null;
        return {
            members,
            rep,
            cap_crafts: members.reduce((sum, m) => sum + m.cap_crafts, 0),
            target_req: first_req === null ? null : {
                ...first_req,
                coeff_per_target: members.reduce((sum, m) => sum + (target_reqs.get(m.key)?.coeff_per_target ?? 0), 0),
            },
        };
    });

    // Decompose into connected components of (groups U active hubs): components share only T
    const groupNode = (g: number) => `g:${g}`;
    const hubNode = (k: string, hub: string) => `h:${k}\0${hub}`;
    const connected = new ConnectedComponents<string>(groups.map((_, g) => groupNode(g)));

    for (let g = 0; g < groups.length; g++) {
        for (const [k, { sources }] of constrained_takes.get(groups[g].rep.key)!) {
            for (const src of sources) {
                const src_g = group_of_producer.get(src);
                connected.join(groupNode(g), src_g !== undefined ? groupNode(src_g) : hubNode(k, src));
            }
        }
    }
    for (const [k, hubs] of active_hubs) {
        const transport = transport_by_item.get(k)!;
        for (const hub of hubs) {
            const h_node = hubNode(k, hub);
            for (const src of transport.in_links.get(hub) ?? []) {
                const src_g = group_of_producer.get(src);
                if (src_g !== undefined) connected.join(h_node, groupNode(src_g));
                else if (hubs.has(src)) connected.join(h_node, hubNode(k, src));
            }
        }
    }

    const comp_groups = new Map<string, number[]>();
    for (let g = 0; g < groups.length; g++) pushTo(comp_groups, connected.find(groupNode(g)), g);

    const comp_hubs = new Map<string, Map<string, Set<string>>>();
    for (const [k, hubs] of active_hubs) {
        for (const hub of hubs) {
            const h_node = hubNode(k, hub);
            if (!connected.has(h_node)) continue;
            const root = connected.find(h_node);
            let by_item = comp_hubs.get(root);
            if (!by_item) { by_item = new Map(); comp_hubs.set(root, by_item); }
            let set = by_item.get(k);
            if (!set) { set = new Set(); by_item.set(k, set); }
            set.add(hub);
        }
    }

    let planned_loaded = false;
    let planned_rates: Map<string, PlannedRate> | null = null;
    const getPlannedRates = (): Map<string, PlannedRate> | null => {
        if (!planned_loaded) { planned_loaded = true; planned_rates = plannedRatesOf(config); }
        return planned_rates;
    };

    const pools: SetpointLimitPool[] = [];
    const marked_by_key = new Map<string, SetpointLimitProducer>();
    interface CompFreeProblem {
        readonly g_list: readonly number[];
        readonly num_base_vars: number;
        readonly base_rows: readonly LinearRow[];
        readonly base_upper_bounds: readonly number[];
        readonly group_out_flows: ReadonlyMap<string, readonly { readonly col: number; readonly coeff: number }[]>;
    }
    const comp_free_problems: CompFreeProblem[] = [];

    for (const [root, g_list] of comp_groups) {
        if (!g_list.some(g => groups[g].target_req !== null)) continue;

        const local_of_global = new Map(g_list.map((g, idx) => [g, idx] as const));
        const T_COL = 0;
        const localCol = (idx: number) => 1 + idx;
        let next_col = 1 + g_list.length;
        const flow_cols = new Map<string, number>();
        const extra_upper_bounds = new Map<number, number>();
        const getFlowCol = (k: string, u: string, v: string): number => {
            const key = `${k}\0${u}\0${v}`;
            let col = flow_cols.get(key);
            if (col === undefined) { col = next_col++; flow_cols.set(key, col); }
            return col;
        };

        const base_rows: LinearRow[] = [];
        const group_out_flows = new Map<string, { col: number; coeff: number }[]>();
        const hub_in_flows = new Map<string, number[]>();
        const hub_out_flows = new Map<string, { col: number; coeff: number }[]>();

        for (let idx = 0; idx < g_list.length; idx++) {
            for (const [k, { per_craft, sources }] of constrained_takes.get(groups[g_list[idx]].rep.key)!) {
                const source_entities: ({ kind: "group"; idx: number } | { kind: "hub"; hub: string })[] = [];
                const seen_src = new Set<string>();
                for (const src of sources) {
                    const src_g = group_of_producer.get(src);
                    if (src_g !== undefined) {
                        const src_idx = local_of_global.get(src_g)!;
                        if (!seen_src.has(`g:${src_idx}`)) { seen_src.add(`g:${src_idx}`); source_entities.push({ kind: "group", idx: src_idx }); }
                    } else if (!seen_src.has(`h:${src}`)) {
                        seen_src.add(`h:${src}`);
                        source_entities.push({ kind: "hub", hub: src });
                    }
                }
                if (source_entities.length === 1) {
                    const only = source_entities[0];
                    if (only.kind === "group") pushTo(group_out_flows, `${only.idx}\0${k}`, { col: localCol(idx), coeff: per_craft });
                    else pushTo(hub_out_flows, `${k}\0${only.hub}`, { col: localCol(idx), coeff: per_craft });
                } else {
                    const coeffs: { col: number; val: number }[] = [{ col: localCol(idx), val: per_craft }];
                    for (const src of source_entities) {
                        const f_col = getFlowCol(k, src.kind === "group" ? `g:${src.idx}` : `h:${src.hub}`, `g:${idx}`);
                        coeffs.push({ col: f_col, val: -1 });
                        if (src.kind === "group") pushTo(group_out_flows, `${src.idx}\0${k}`, { col: f_col, coeff: 1 });
                        else pushTo(hub_out_flows, `${k}\0${src.hub}`, { col: f_col, coeff: 1 });
                    }
                    base_rows.push({ coeffs, rhs: 0 });
                }
            }
        }

        const local_hubs = comp_hubs.get(root) ?? new Map<string, Set<string>>();
        for (const [k, hubs] of local_hubs) {
            const transport = transport_by_item.get(k)!;
            for (const hub of hubs) {
                const seen_src = new Set<string>();
                for (const src of transport.in_links.get(hub) ?? []) {
                    const src_g = group_of_producer.get(src);
                    if (src_g !== undefined) {
                        const src_idx = local_of_global.get(src_g);
                        if (src_idx === undefined || seen_src.has(`g:${src_idx}`)) continue;
                        seen_src.add(`g:${src_idx}`);
                        const f_col = getFlowCol(k, `g:${src_idx}`, `h:${hub}`);
                        pushTo(group_out_flows, `${src_idx}\0${k}`, { col: f_col, coeff: 1 });
                        pushTo(hub_in_flows, `${k}\0${hub}`, f_col);
                    } else if (hubs.has(src) && !seen_src.has(`h:${src}`)) {
                        seen_src.add(`h:${src}`);
                        const f_col = getFlowCol(k, `h:${src}`, `h:${hub}`);
                        pushTo(hub_out_flows, `${k}\0${src}`, { col: f_col, coeff: 1 });
                        pushTo(hub_in_flows, `${k}\0${hub}`, f_col);
                    }
                }
                const stated_rate = transport.stated_supply.get(hub);
                if (stated_rate !== undefined && stated_rate > 0) {
                    const ext_col = next_col++;
                    extra_upper_bounds.set(ext_col, stated_rate);
                    pushTo(hub_in_flows, `${k}\0${hub}`, ext_col);
                }
            }
            for (const hub of hubs) {
                const key = `${k}\0${hub}`;
                const ins = hub_in_flows.get(key) ?? [];
                const outs = hub_out_flows.get(key) ?? [];
                const exp_amt = export_by_hub.get(key) ?? 0;
                if (outs.length === 0 && exp_amt === 0) continue;
                base_rows.push({
                    coeffs: [...outs.map(({ col, coeff }) => ({ col, val: coeff })), ...ins.map(col => ({ col, val: -1 }))],
                    rhs: -exp_amt,
                });
            }
        }

        const rows: LinearRow[] = [...base_rows];
        for (let idx = 0; idx < g_list.length; idx++) {
            const group = groups[g_list[idx]];
            const req = group.target_req;
            const c_col = localCol(idx);
            if (req !== null && (req.kind === "fluid" || req.kind === "destroyed")) {
                rows.push({ coeffs: [{ col: T_COL, val: req.coeff_per_target }, { col: c_col, val: -1 }], rhs: 0 });
            }
            const made_target_key = req?.kind === "made" ? itemKey(req.item) : null;
            for (const [k, { per_craft }] of group.rep.yields) {
                const outs = group_out_flows.get(`${idx}\0${k}`) ?? [];
                const is_made_target = k === made_target_key;
                if (outs.length === 0 && !is_made_target) continue;
                const coeffs: { col: number; val: number }[] = [{ col: c_col, val: -per_craft }];
                if (is_made_target) coeffs.push({ col: T_COL, val: req!.coeff_per_target });
                for (const { col, coeff } of outs) coeffs.push({ col, val: coeff });
                rows.push({ coeffs, rhs: 0 });
            }
        }

        const num_vars = next_col;
        const objective = new Array<number>(num_vars).fill(0);
        objective[T_COL] = 1;
        const base_upper_bounds = new Array<number>(num_vars).fill(Infinity);
        for (let idx = 0; idx < g_list.length; idx++) base_upper_bounds[localCol(idx)] = groups[g_list[idx]].cap_crafts;
        for (const [col, ub] of extra_upper_bounds) base_upper_bounds[col] = ub;
        comp_free_problems.push({ g_list, num_base_vars: num_vars, base_rows, base_upper_bounds, group_out_flows });

        // Forward adjacency for tracing unstated internal belts downstream of a limiting pool
        const group_to_hubs = new Map<number, { k: string; hub: string }[]>();
        const group_to_groups = new Map<number, number[]>();
        const hub_to_hubs = new Map<string, { k: string; hub: string }[]>();
        const hub_to_groups = new Map<string, number[]>();
        for (let idx = 0; idx < g_list.length; idx++) {
            for (const [k, { sources }] of constrained_takes.get(groups[g_list[idx]].rep.key)!) {
                for (const src of sources) {
                    const src_g = group_of_producer.get(src);
                    if (src_g !== undefined) {
                        const src_idx = local_of_global.get(src_g);
                        if (src_idx !== undefined) pushTo(group_to_groups, src_idx, idx);
                    } else if (local_hubs.get(k)?.has(src)) {
                        pushTo(hub_to_groups, `${k}\0${src}`, idx);
                    }
                }
            }
        }
        for (const [k, hubs] of local_hubs) {
            const transport = transport_by_item.get(k)!;
            for (const hub of hubs) {
                for (const src of transport.in_links.get(hub) ?? []) {
                    const src_g = group_of_producer.get(src);
                    if (src_g !== undefined) {
                        const src_idx = local_of_global.get(src_g);
                        if (src_idx !== undefined) pushTo(group_to_hubs, src_idx, { k, hub });
                    } else if (hubs.has(src)) {
                        pushTo(hub_to_hubs, `${k}\0${src}`, { k, hub });
                    }
                }
            }
        }
        const internalBeltsFor = (tight: readonly number[]): number[] => {
            const seen_groups = new Set<number>(tight);
            const seen_hubs = new Set<string>();
            const g_queue = [...tight];
            const h_queue: { k: string; hub: string }[] = [];
            const belts = new Set<number>();
            let gi = 0, hi = 0;
            while (gi < g_queue.length || hi < h_queue.length) {
                while (gi < g_queue.length) {
                    const g_idx = g_queue[gi++];
                    for (const next_g of group_to_groups.get(g_idx) ?? []) {
                        if (!seen_groups.has(next_g)) { seen_groups.add(next_g); g_queue.push(next_g); }
                    }
                    for (const next_h of group_to_hubs.get(g_idx) ?? []) {
                        const tag = `${next_h.k}\0${next_h.hub}`;
                        if (!seen_hubs.has(tag)) { seen_hubs.add(tag); h_queue.push(next_h); }
                    }
                }
                while (hi < h_queue.length) {
                    const { k, hub } = h_queue[hi++];
                    const transport = transport_by_item.get(k)!;
                    if (hub.startsWith("belt:") && !transport.stated_supply.has(hub)) belts.add(numberOf(hub));
                    const tag = `${k}\0${hub}`;
                    for (const next_h of hub_to_hubs.get(tag) ?? []) {
                        const next_tag = `${next_h.k}\0${next_h.hub}`;
                        if (!seen_hubs.has(next_tag)) { seen_hubs.add(next_tag); h_queue.push(next_h); }
                    }
                    for (const next_g of hub_to_groups.get(tag) ?? []) {
                        if (!seen_groups.has(next_g)) { seen_groups.add(next_g); g_queue.push(next_g); }
                    }
                }
            }
            return [...belts].sort((a, b) => a - b);
        };

        const upper_bounds = [...base_upper_bounds];

        for (let round = 0; round < g_list.length; round++) {
            const outcome = solveBoundedLp(num_vars, objective, upper_bounds, rows);
            if (outcome.status === "incomplete") return EMPTY_LIMITS;
            if (outcome.status !== "optimal") break;
            const max_per_copy = outcome.value;
            if (!Number.isFinite(max_per_copy) || !(asked_per_copy > max_per_copy * (1 + RELATIVE_MARGIN))) break;

            const scale = Math.max(max_per_copy, 1e-12);
            const tight_locals: number[] = [];
            for (let idx = 0; idx < g_list.length; idx++) {
                const col = localCol(idx);
                const dual = outcome.upper_duals.get(col);
                if (dual !== undefined && dual * upper_bounds[col] > DUAL_REL_TOL * scale) tight_locals.push(idx);
            }
            if (tight_locals.length === 0) break;

            const highest_setpoint = max_per_copy * copies;
            const pool_members = tight_locals.flatMap(idx => groups[g_list[idx]].members);
            const assumed_internal_belts = internalBeltsFor(tight_locals);
            const planned = getPlannedRates();
            const over_one = planned === null ? [] : pool_members.filter(m => {
                const rate = planned.get(m.key);
                return rate !== undefined && rate.share > 1 + RELATIVE_MARGIN;
            });
            const chosen = over_one.length > 0 ? over_one : pool_members;

            const fallbackResultOf = (m: ProducerInfo): { item: ItemRef; capacity: number } => {
                const outs = producer_out_targets.get(m.key);
                if (outs !== undefined && outs.size === 1) {
                    const [only_key] = outs.keys();
                    const y = m.yields.get(only_key);
                    if (y !== undefined) return { item: y.item, capacity: y.per_craft * m.cap_crafts };
                }
                return { item: m.main_item, capacity: m.capacity_per_second };
            };

            const marked: SetpointLimitProducer[] = chosen.map(m => {
                const rate = planned?.get(m.key);
                const fallback = rate === undefined ? fallbackResultOf(m) : null;
                return {
                    kind: m.kind,
                    id: m.id,
                    item: rate?.item ?? fallback!.item,
                    capacity_per_second: rate?.capacity ?? fallback!.capacity,
                    planned_per_second: rate?.rate ?? null,
                    planned_share: rate?.share ?? null,
                    highest_setpoint,
                    assumed_internal_belts,
                };
            });
            for (const entry of marked) marked_by_key.set(`${entry.kind}:${entry.id}`, entry);
            pools.push({
                highest_setpoint,
                pool: pool_members.map(m => ({ kind: m.kind, id: m.id })),
                marked,
                assumed_internal_belts,
            });

            for (const idx of tight_locals) upper_bounds[localCol(idx)] = Infinity;
        }
    }

    if (pools.length === 0) return EMPTY_LIMITS;

    // Solve once more per target-bearing component with free target-machine shares to tell whether uneven shares can still hold
    let free_total_per_copy = 0;
    let free_known = true;
    for (const comp of comp_free_problems) {
        const free_rows: LinearRow[] = [...comp.base_rows];
        let free_vars = comp.num_base_vars;
        const target_cols: number[] = [];
        for (let idx = 0; idx < comp.g_list.length; idx++) {
            const group = groups[comp.g_list[idx]];
            const req = group.target_req;
            const c_col = 1 + idx;
            const t_col = req !== null ? free_vars++ : -1;
            if (t_col >= 0) target_cols.push(t_col);
            if (req !== null && (req.kind === "fluid" || req.kind === "destroyed")) {
                free_rows.push({ coeffs: [{ col: t_col, val: 1 }, { col: c_col, val: -req.per_craft }], rhs: 0 });
            }
            const made_target_key = req?.kind === "made" ? itemKey(req.item) : null;
            for (const [k, { per_craft }] of group.rep.yields) {
                const outs = comp.group_out_flows.get(`${idx}\0${k}`) ?? [];
                const is_made_target = k === made_target_key;
                if (outs.length === 0 && !is_made_target) continue;
                const coeffs: { col: number; val: number }[] = [{ col: c_col, val: -per_craft }];
                if (is_made_target) coeffs.push({ col: t_col, val: 1 });
                for (const { col, coeff } of outs) coeffs.push({ col, val: coeff });
                free_rows.push({ coeffs, rhs: 0 });
            }
        }
        const free_obj = new Array<number>(free_vars).fill(0);
        for (const col of target_cols) free_obj[col] = 1;
        const free_ub = [...comp.base_upper_bounds, ...new Array<number>(free_vars - comp.num_base_vars).fill(Infinity)];
        const free_out = solveBoundedLp(free_vars, free_obj, free_ub, free_rows);
        if (free_out.status === "optimal" && Number.isFinite(free_out.value)) {
            free_total_per_copy += free_out.value;
        } else if (free_out.status === "infeasible") {
            free_total_per_copy += 0;
        } else {
            free_known = false;
            break;
        }
    }

    const free_share_highest_setpoint = free_known ? free_total_per_copy * copies : null;
    const uneven_shares_can_hold = !free_known || !(asked_per_copy > free_total_per_copy * (1 + RELATIVE_MARGIN));

    pools.sort((a, b) => a.highest_setpoint - b.highest_setpoint);
    const limited = producers.flatMap(p => {
        const entry = marked_by_key.get(p.key);
        return entry === undefined ? [] : [entry];
    });
    return {
        limited,
        pools,
        highest_setpoint: pools[0].highest_setpoint,
        free_share_highest_setpoint,
        uneven_shares_can_hold,
    };
}
