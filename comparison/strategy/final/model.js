const path = require("path");
const { dist } = require(process.env.CLOCK_GENERATOR_ROOT + "/scripts/lib.js");
const { toPlannerFacts } = dist("crafting/facts/to-planner-facts.js");
const { OutputCyclePlan } = dist("crafting/sequence/cycle/output-cycle.js");
const { EntityTransferCountMap } = dist("crafting/sequence/cycle/swing-counts.js");
const { createEntityRegistryFromConfig } = dist("crafting/sequence/config-registry.js");
const { ignoredLcmItemsOf } = dist("crafting/plan/allocation/composition.js");
const { composedPeriod } = dist("config/setpoint-rate.js");
const { TargetProductionRate } = dist("crafting/generate/target-production-rate.js");
const { withInternalTerminalSwingCount } = dist("crafting/generate/output-swing-pass.js");
const { fraction } = dist("data-types/fraction.js");
const data = dist("data/factorio-data-service.js");
const rankOf = item => data.FactorioDataService.itemInventoryRankOrThrow(item);
const key = item => typeof item === "string" ? item : `${item.name}|${item.quality ?? "normal"}`;
function flowsOf(config) {
    const one = withInternalTerminalSwingCount(config, 1);
    const target = TargetProductionRate.fromConfig(one.setpoint);
    const cycle = OutputCyclePlan.create(target, createEntityRegistryFromConfig(one), one, fraction(1), one.overrides);
    const ignored = ignoredLcmItemsOf(cycle);
    const cycles = EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
    const ticks = composedPeriod(cycle.total_duration_ticks, 1, target.exact_setpoint);
    const hands = new Map();
    for (const [id, it] of cycle.entity_transfer_map) {
        const items = new Map();
        for (const t of it.item_transfers) items.set(key(t.item_name), (items.get(key(t.item_name)) ?? 0) + t.transfer_count.get_numerator / t.transfer_count.get_denominator);
        hands.set(id.id, items);
    }
    return { n: ticks.get_numerator, d: ticks.get_denominator, cycles, hands };
}
function modelOf(config) {
    const facts = toPlannerFacts(config);
    const nodes = new Map(facts.nodes.map(n => [n.key, n]));
    const arms = new Map();
    for (const e of facts.edges) {
        if (e.via !== "inserter") continue;
        const conf = config.inserters.find((it, i) => `inserter:${it.id ?? i + 1}` === e.entity);
        const arm = arms.get(e.entity) ?? { id: e.entity, items: [], from: null, to: null, conf, rot: e.rotation_ticks, wait: e.hand.wait_for_full_hand };
        arm.items.push({ key: key(e.item), hand: e.hand.by_item, pickup: e.planned.pickup, drop: e.planned.drop, cycle: e.planned.cycle, from: e.from, from_lanes: e.from_lanes, to: e.to, lands: e.lands_in });
        arm.items[arm.items.length - 1].ref = e.item;
        arms.set(e.entity, arm);
    }
    for (const arm of arms.values()) {
        const stack = nodes.get(arm.items[0].from).lane?.stack;
        if (stack) for (const it of arm.items) { const takes = Math.min(it.pickup, Math.max(1, Math.ceil(it.hand / stack))); it.cycle -= it.pickup - takes; it.pickup = takes; }
        arm.source = nodes.get(arm.items[0].from); arm.sink = nodes.get(arm.items[0].to);
        if (arm.source.kind === "container" && arm.items.length > 1) arm.items.sort((a, b) => rankOf(b.ref) - rankOf(a.ref));
        const near = arm.conf.source.near_lane;
        if (near !== undefined && arm.items.length > 1) arm.items.sort((a, b) => (nodes.get(b.from).lane?.lane === near) - (nodes.get(a.from).lane?.lane === near));
    }
    const placements = facts.edges.filter(e => e.via === "placement").map(e => ({ placer: e.entity, item: key(e.item), to: e.to, stop: e.into_machine_stop, lands: e.lands_in }));
    return { facts, nodes, arms: [...arms.values()], placements };
}
module.exports = { modelOf, flowsOf, key, dist };
