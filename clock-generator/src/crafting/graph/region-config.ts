import { ItemSet, itemLabel, sameItem } from "../../data/item-ref";
/**
 * The config of one repeated group of machines of a build, cut out of it so that it can be planned alone, as if it were the
 * build: the group's machines, drills and arms; the anchor machine at its own speed and every part that matches no other; every
 * arm of the anchor that touches the group or touches no group; and every belt and chest a kept arm or drill takes from or drops
 * on. The other groups, their drills and the anchor arms that touch only them are left out. The setpoint is the build's rate over
 * the number of groups; `copies`, `copy_offset`, each lane's `sharing` and every `sink.drop` stay as the build states them.
 * A belt that holds a lane the groups share (`RegionOrbit.shared_lanes`) is kept whole. Its export of an item (each lane of the
 * item with a `consumption_per_second`) is over the number of groups where only the groups' arms drop the item onto the belt,
 * each group with as many: each group exports its share. Where no group drops the item onto it, the export stays whole.
 *
 * Kept inserters get an explicit id, their key in the whole build (`id`, else their place in the list), so that a window key means
 * the same arm in both configs. A build is not cut (`not_cut`, with the code) where a machine that makes the target lies outside
 * the groups, an arm lies in no group and is not the anchor's, a kept arm or drill has an end outside what is kept, the config
 * names output inserters by their number among all copies (`output_belt`), or the groups drop an item onto a shared belt that
 * exports it together with an arm outside them or with unequal numbers of arms (`shared_export`): their share is not known.
 * A cut that shares out an export is also refused where the feasibility pass cannot carry its share (`infeasible`).
 */
import { FeasibilityError, type Config } from "../../config";
import { withByProductLanes, withDemandsKept } from "../../config/by-product-lanes";
import { gcdNumberSigned } from "../../data-types/fraction";
import { assertFeasible, graphOf } from "../plan";
import type { RegionOrbit } from "./regions";
import { plannedOutputLinesOf } from "../../config/output-lines-plan";
import { recipeForItemTransfers } from "../../config/output-transfer";

export type RegionCutRefusal = "output_belt" | "output_lines" | "target_outside_regions" | "arm_in_no_region" | "end_outside_cut" | "shared_export" | "infeasible";

export type RegionCut =
    | {
        kind: "cut";
        config: Config;
        /** The region's key ("machine:4/region:1") */
        region: string;
        /** The whole build's inserter keys kept, and the anchor arms left out */
        kept_inserters: string[];
        dropped_anchor_arms: string[];
    }
    | { kind: "not_cut"; reason: RegionCutRefusal; detail: string };

/** The entity of a node key: "belt:4/lane:1" is "belt:4" */
const entityOf = (node: string): string => node.split("/")[0];

/** The number of a key: "inserter:12" is 12 */
const numberOf = (key: string): number => Number(key.split(":")[1]);

/** An inserter end as the finder keys it */
function endKey(end: { type: string; id: number }): string {
    return `${end.type}:${end.id}`;
}

/** The inserter keys of a config, as the planner facts key them: its id, else its place in the list from 1 */
export function inserterKeysOf(config: Pick<Config, "inserters">): string[] {
    return config.inserters.map((inserter, index) => `inserter:${inserter.id ?? index + 1}`);
}

/** The build's rate over n, reduced where it is a fraction */
function rateOver(rate: Config["setpoint"]["items_per_second"], n: number): Config["setpoint"]["items_per_second"] {
    if (typeof rate === "number") return rate / n;
    const divisor = gcdNumberSigned(rate.numerator, rate.denominator * n);
    return { numerator: rate.numerator / divisor, denominator: rate.denominator * n / divisor };
}

/** The config of region `k` of the orbit (see the module) */
export function cutRegionConfig(given: Config, orbit: RegionOrbit, k: number): RegionCut {
    const config = withByProductLanes(given);
    const refuse = (reason: RegionCutRefusal, detail: string): RegionCut => ({ kind: "not_cut", reason, detail });
    if (config.output_belt !== undefined) return refuse("output_belt", "the output belt names output inserters by their number among all copies");
    // output lines a component of which may install name their drops by inserter and copy over the whole build; a section of
    // fallbacks only, or one no drop of which is eligible, is cut as before (output-lines-plan.ts)
    if (plannedOutputLinesOf(config) !== null) return refuse("output_lines", "the output lines name the drops of every copy of the build, by inserter and copy");
    const keys = inserterKeysOf(config);
    const anchor_machine = orbit.anchor[0];
    const anchor_arms = orbit.anchor.filter(node => node.startsWith("inserter:"));
    const unmatched = orbit.anchor.slice(1).filter(node => !node.startsWith("inserter:"));
    const region_entities = orbit.regions.map(region => new Set(region.nodes.map(entityOf)));
    const any_region = new Set(region_entities.flatMap(set => [...set]));
    const mine = region_entities[k];
    const kept_entities = new Set([...mine, anchor_machine, ...unmatched.map(entityOf)]);
    const target = config.setpoint.item;
    const outside = config.machines.filter(machine => !any_region.has(`machine:${machine.id}`)
        && recipeForItemTransfers(machine.recipe).results.some(result => sameItem(result.name, target)));
    if (outside.length > 0) return refuse("target_outside_regions", outside.map(machine => `machine:${machine.id}`).join(" "));

    const kept = new Set(orbit.regions[k].arms.filter(arm => arm.startsWith("inserter:")));
    const dropped: string[] = [];
    config.inserters.forEach((inserter, index) => {
        const key = keys[index];
        if (!anchor_arms.includes(key)) return;
        const ends = [endKey(inserter.source), endKey(inserter.sink)];
        if (ends.some(end => mine.has(end)) || !ends.some(end => any_region.has(end))) kept.add(key);
        else dropped.push(key);
    });
    const in_regions = new Set(orbit.regions.flatMap(region => region.arms));
    const stray = keys.filter(key => !kept.has(key) && !dropped.includes(key) && !in_regions.has(key));
    if (stray.length > 0) return refuse("arm_in_no_region", stray.join(" "));

    const belts = new Set<number>(), chests = new Set<number>();
    const inserters: Config["inserters"] = [];
    for (const [index, inserter] of config.inserters.entries()) {
        const key = keys[index];
        if (!kept.has(key)) continue;
        inserters.push({ ...inserter, id: Number(key.split(":")[1]) });
        for (const end of [inserter.source, inserter.sink]) {
            if (end.type === "belt") belts.add(end.id);
            else if (end.type === "chest") chests.add(end.id);
            else if (!kept_entities.has(endKey(end))) return refuse("end_outside_cut", `${key} at ${endKey(end)}`);
        }
    }
    const drills = (config.drills?.configs ?? []).filter(drill => kept_entities.has(`drill:${drill.id}`));
    for (const drill of drills) {
        if (drill.target.type === "belt") belts.add(drill.target.id);
        else if (drill.target.type === "chest") chests.add(drill.target.id);
        else if (!kept_entities.has(endKey(drill.target))) return refuse("end_outside_cut", `drill:${drill.id} at ${endKey(drill.target)}`);
    }
    // a belt that holds a lane the regions share: its export of an item (the build asks it of the belt, all its lanes of the item
    // together) is shared out only where the regions alone drop the item onto the belt, each region with as many arms
    const shared_belts = new Set((orbit.shared_lanes ?? []).map(entityOf));
    const exportOf = (lane: Config["belts"][number]["lanes"][number]): number =>
        "consumption_per_second" in lane && lane.consumption_per_second !== undefined ? lane.consumption_per_second : 0;
    const exporting = config.belts.filter(belt => belts.has(belt.id) && shared_belts.has(`belt:${belt.id}`) && belt.lanes.some(lane => exportOf(lane) > 0));
    const shared_exports = new Map<number, ItemSet>();
    if (exporting.length > 0) {
        const built = graphOf(config);
        if (built === null) return refuse("shared_export", "the build's graph cannot be made");
        const region_of = new Map(orbit.regions.flatMap((region, r) => region.arms.map(arm => [arm, r] as const)));
        for (const belt of exporting) {
            const shared = new ItemSet();
            shared_exports.set(belt.id, shared);
            for (const item of new ItemSet(belt.lanes.flatMap(lane => exportOf(lane) > 0 && lane.ingredient !== null ? [lane.ingredient] : []))) {
                const arms = [...new Set(built.graph.edges.filter(edge => edge.via === "inserter" && sameItem(edge.item, item)
                    && entityOf(edge.to) === `belt:${belt.id}`).map(edge => edge.entity))].sort((a, b) => numberOf(a) - numberOf(b));
                const per_region = orbit.regions.map((_, r) => arms.filter(arm => region_of.get(arm) === r).length);
                // no region drops the item onto the belt: its export is not theirs, and stays whole
                if (per_region.every(n => n === 0)) continue;
                const outside = arms.filter(arm => !region_of.has(arm));
                if (outside.length > 0) return refuse("shared_export", `belt:${belt.id} ${itemLabel(item)}: ${outside.join(" ")} outside the groups`);
                if (per_region.some(n => n !== per_region[0])) return refuse("shared_export", `belt:${belt.id} ${itemLabel(item)}: ${per_region.join(" and ")} arms of the groups`);
                shared.add(item);
            }
        }
    }
    const sharedOut = (belt: Config["belts"][number]): Config["belts"][number] => {
        if (!exporting.includes(belt)) return belt;
        const lanes = belt.lanes.map(lane => exportOf(lane) > 0 && lane.ingredient !== null && shared_exports.get(belt.id)?.has(lane.ingredient)
            ? { ...lane, consumption_per_second: exportOf(lane) / orbit.regions.length } : lane);
        return { ...belt, lanes: lanes as typeof belt.lanes };
    };
    const cut: Config = withDemandsKept({
        ...config,
        machines: config.machines.filter(machine => kept_entities.has(`machine:${machine.id}`)),
        inserters,
        belts: config.belts.filter(belt => belts.has(belt.id)).map(sharedOut),
        ...(config.chests !== undefined && { chests: config.chests.filter(chest => chests.has(chest.id)) }),
        ...(config.drills !== undefined && { drills: { ...config.drills, configs: drills } }),
        setpoint: { ...config.setpoint, items_per_second: rateOver(config.setpoint.items_per_second, orbit.regions.length) },
    });
    // Equal arm counts do not imply equal capacity on each belt: matching hands may drop onto different shared belts.
    // This is an optional planning input, so an infeasible share leaves the whole build's candidates in place.
    if (shared_exports.size > 0) {
        try {
            assertFeasible(cut);
        } catch (error) {
            if (error instanceof FeasibilityError) return refuse("infeasible", error.message);
            throw error;
        }
    }
    return { kind: "cut", config: cut, region: orbit.regions[k].key, kept_inserters: keys.filter(key => kept.has(key)), dropped_anchor_arms: dropped };
}
