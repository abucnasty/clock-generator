import { itemLabel } from "../../../data/item-ref";
import { sameItem } from "../../../data/item-ref";
import { rateDecimal, rateText, type SetpointRate } from "../../../config/setpoint-rate";
import { TargetCounts, type Config } from "../../../config";
import { withoutOutsideSupply } from "../../../config/outside-supply";
import { ItemName } from "../../../data";
import Fraction, { fraction } from "../../../data-types/fraction";
import { Entity, Inserter, Machine, ReadableEntityRegistry } from "../../../entities";
import { createEntityRegistryFromConfig } from "../config-registry";
import type { OutputCyclePlan } from "./output-cycle";
import { buildOutputInsertersOf, insertersBringingIn, resultTakersOf } from "./swing-counts";

/**
 * Where a target is counted. A target that counts the item made is counted at the inserters that take it out of the
 * build, from the machines that make it (`buildOutputInsertersOf`). A target that counts the item destroyed is counted
 * at the inserters that bring it into the build from outside it, into the machines that destroy it: machines that
 * place their results themselves into a result target (a recycler that voids ore), whose results are not counted.
 */
export interface TargetItem {
    readonly item: ItemName;
    readonly counts: TargetCounts;
}

type Registry = Pick<ReadableEntityRegistry, "getAll">;

/** The machines the target is counted at: those that make the item, or those that destroy it as it comes in from outside */
export function targetMachinesOf(target: TargetItem, registry: Registry): Machine[] {
    const machines = registry.getAll().filter(Entity.isMachine);
    if (target.counts === "made") {
        return machines.filter(machine => sameItem(machine.output.item_name, target.item));
    }
    return machines.filter(machine => machine.inputs.has(target.item) && insertersBringingIn(machine, target.item, registry).length > 0);
}

/** The inserters a target machine's share of the target is counted at */
export function targetInsertersOf(machine: Machine, target: TargetItem, registry: Registry): Inserter[] {
    return target.counts === "made" ? buildOutputInsertersOf(machine, registry) : insertersBringingIn(machine, target.item, registry);
}

/** The target of a config's `setpoint` */
export function targetItemOf(setpoint: { item: ItemName; counts?: TargetCounts }): TargetItem {
    return { item: setpoint.item, counts: setpoint.counts ?? "made" };
}

/** The inserters where a clock counts the target. Without a registry, inspect one copy of the build. */
export function outputArmsOf(config: Config, registry: Registry = createEntityRegistryFromConfig(withoutOutsideSupply(config))): Set<string> {
    const target = targetItemOf(config.setpoint);
    return new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
}

/** Whether two output machines give the target through one container, so the inserters that empty it count for both together */
export function outputMachinesShareContainer(config: Config, registry: Registry = createEntityRegistryFromConfig(withoutOutsideSupply(config))): boolean {
    const target = targetItemOf(config.setpoint);
    const arms = targetMachinesOf(target, registry).flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id));
    return new Set(arms).size < arms.length;
}

/**
 * The output swings of each output machine in `parts` base cycles, unrounded: machines of unequal speed have different
 * counts, and a fraction of a swing a base cycle adds up. Output machines that fill one container
 * have one count together (`outputMachinesShareContainer`). For a destroyed target, the swings that bring the item into each machine that destroys it.
 */
export function outputSwingsByMachine(cycle: Pick<OutputCyclePlan, "entity_transfer_map" | "production_rate">, output_arms: ReadonlySet<string>, parts: number): number[] {
    const by_end = new Map<string, Fraction>();
    for (const [entity_id, { entity, total_transfer_count }] of cycle.entity_transfer_map.entries()) {
        if (!Entity.isInserter(entity) || !output_arms.has(entity_id.id)) continue;
        const end = (cycle.production_rate.counts === "destroyed" ? entity.sink : entity.source).entity_id.id;
        by_end.set(end, (by_end.get(end) ?? fraction(0)).add(total_transfer_count));
    }
    return Array.from(by_end.values(), swings => swings.multiply(parts).toDecimal());
}

/**
 * The refusal of a target that counts as made an item a machine places into its result target and the build takes back
 * into that machine, none of it leaving the build: a recycler that voids ore, with what it gives back as the target (as
 * the cuts of the ore voider benchmark were first written, before a target could count an item destroyed). It names the
 * target to write instead: the item destroyed, at the rate the given one stands for (crafts are what comes back over its
 * expected amount a craft; each destroys what it uses less what comes back). Null for any other target.
 */
export function returnedTargetRefusal(target: TargetItem, items_per_second: SetpointRate, registry: Registry): string | null {
    if (target.counts !== "made") {
        return null;
    }
    for (const machine of targetMachinesOf(target, registry)) {
        const takers = resultTakersOf(machine, target.item, registry);
        if (machine.result_target === undefined || takers.length === 0 || buildOutputInsertersOf(machine, registry).length > 0
            || takers.some(taker => taker.sink.entity_id.id !== machine.entity_id.id) || !machine.inputs.has(target.item)) {
            continue;
        }
        const back = machine.output.amount_per_craft.toDecimal();
        const used = machine.inputs.getOrThrow(target.item).ingredient.amount;
        const destroyed = Number((rateDecimal(items_per_second) * (used - back) / back).toFixed(6));
        const requested = typeof items_per_second === "number" ? Number(items_per_second.toFixed(6)) : rateText(items_per_second);
        return `Machine ${machine.entity_id.number} places the ${itemLabel(target.item)} of the target into ${machine.result_target}, and the build takes `
            + "all of it back into the machine: none leaves the build, so it is not made. A machine that destroys an item it is brought "
            + `is planned on what it destroys: set \`setpoint.counts\` to "destroyed" and \`items_per_second\` to the ${itemLabel(target.item)} it is `
            + `brought from outside, ${destroyed} for the ${requested} a second it gives back.`;
    }
    return null;
}
