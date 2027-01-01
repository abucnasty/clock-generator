import { FactorioDataService } from "../../../data/factorio-data-service";
import { itemLabel, type ItemRef } from "../../../data/item-ref";
import { setpointSchemaRefusalOf, type SetpointSchemaRefusal } from "../../../config/setpoint-check";
import { sameItem } from "../../../data/item-ref";
import { rateDecimal, rateText, type SetpointRate } from "../../../config/setpoint-rate";
import { TargetCounts, type Config } from "../../../config";
import { isFluidSetpoint } from "../../../config/setpoint-check";
import { withoutOutsideSupply } from "../../../config/outside-supply";
import { ItemName } from "../../../data";
import { fraction } from "../../../data-types/fraction";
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

/** One authoritative target refusal for a build, matching ConfigSchema's order before `outputsOfBuild`. */
export type TargetRefusal =
    | SetpointSchemaRefusal
    | { kind: "missing-machine"; item: ItemRef; counts: TargetCounts };

/**
 * ConfigSchema's setpoint refusals first, then `outputsOfBuild`'s missing-machine check (`targetMachinesOf`).
 * Null when the target is allowed or the config cannot be checked yet (missing data or build error).
 */
export function targetRefusalOf(config: Config): TargetRefusal | null {
    if (!FactorioDataService.isAvailable() || !config.setpoint?.item) return null;
    try {
        const schema_refusal = setpointSchemaRefusalOf(config);
        if (schema_refusal !== null) return schema_refusal;
        if (config.machines.length === 0) return null;
        const target = targetItemOf(config.setpoint);
        return targetMachinesOf(target, createEntityRegistryFromConfig(config)).length === 0
            ? { kind: "missing-machine", ...target }
            : null;
    } catch {
        return null;
    }
}

/** The inserters where a clock counts the target. Without a registry, inspect one copy of the build. */
export function outputArmsOf(config: Config, registry: Registry = createEntityRegistryFromConfig(withoutOutsideSupply(config))): Set<string> {
    const target = targetItemOf(config.setpoint);
    return new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
}

/**
 * The output swings in a row, where this count is known to be true of every output machine. It is given only if every
 * inserter the target is counted at takes from the output machine itself (nothing between, such as a chest), and every
 * output machine makes the same whole number of swings in each part of the period. For a destroyed target, the same holds
 * of the inserters that drop into each machine that destroys it. Undefined in every other case.
 */
export function evenOutputSwings(config: Config, cycle: Pick<OutputCyclePlan, "entity_transfer_map">): number | undefined {
    if (isFluidSetpoint(config)) return undefined;
    const registry = createEntityRegistryFromConfig(withoutOutsideSupply(config));
    const target = targetItemOf(config.setpoint);
    const planned = new Map(Array.from(cycle.entity_transfer_map.entries(), ([id, { total_transfer_count }]) => [id.id, total_transfer_count]));
    const swings_of = targetMachinesOf(target, registry).map(machine => {
        const inserters = targetInsertersOf(machine, target, registry);
        const direct = inserters.every(it => (target.counts === "made" ? it.source : it.sink).entity_id.id === machine.entity_id.id);
        return direct ? inserters.reduce((sum, it) => sum.add(planned.get(it.entity_id.id) ?? fraction(0)), fraction(0)).toDecimal() : 0;
    });
    const [first, ...others] = swings_of;
    return first > 0 && Number.isInteger(first) && others.every(swings => swings === first) ? first : undefined;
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
