import { sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { isPositiveRate } from "../../config/setpoint-rate";
import { assertOutputTransferGenerationSupported } from "../../config/output-transfer-generation";
import assert from "../../common/assert";
import { Config } from "../../config";
import { assertInserterCoverage } from "../../config/inserter-coverage-validator";
import { assertRecipesKnown } from "../../config/unknown-recipe";
import { validateCopies } from "../../config/copies-validator";
import { assertFeasible } from "../plan";
import { Entity } from "../../entities";
import { decimalOf } from "../../entities/traits/ratio";
import { handOfItem, traitsOf, traitsOfMachine } from "../../entities/traits/traits-of";
import { pushTo } from "../plan/feasibility/demand";
import { OutputCyclePlan, plannedMadeOf } from "../sequence/cycle/output-cycle";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { TargetProductionRate } from "./target-production-rate";

export interface MachineTargetRate {
    machine_id: number;
    /** Expected rates of every correlated result at the same planned crafting share. */
    outputs: { item_name: ItemRef; rate_per_second: number }[];
    /** Planned main-product rate for one machine in one copy of the build. */
    output_rate_per_second: number;
    /** Demand / capacity; may exceed 1 when the requested target is too high. */
    crafting_share: number;
}

/**
 * Steady-state demand at the requested target, using the clock planner's routing, productivity,
 * fuel and recipe-loop accounting. A machine that places its results itself into a container (a recycler with a
 * result target) makes what its plan takes out of that container, or, beside others that place into it, what the plan has
 * it make. A single output swing fixes the units; its size cancels when
 * converted to items/second. No prepare simulation or clock search is needed for this preview.
 *
 * The plan is the entity registry's; what each machine makes, uses and places, and each inserter's hand, are read from
 * the config's traits: the Yield (rates a second, amounts a craft), the Production (amounts a craft of the ingredients),
 * the Placement (a placer's target and where each result lands in it: placements as edges) and the Hand.
 */
export function computeMachineTargetRates(config: Config): MachineTargetRate[] {
    assertRecipesKnown(config);
    assertOutputTransferGenerationSupported(config);
    validateCopies(config);
    assert(isPositiveRate(config.setpoint.items_per_second),
        "Set a positive setpoint to see at-target rates.");
    assertInserterCoverage(config);
    assertFeasible(config);
    const registry = createEntityRegistryFromConfig(config);
    const target = TargetProductionRate.fromConfig(config.setpoint);
    const cycle = OutputCyclePlan.forRates(target, registry, config);
    const seconds = cycle.total_duration_ticks.divide(60);
    const traits = traitsOf(config);
    // the machines in the registry's order, each with its traits
    const machines = registry.getAll().filter(Entity.isMachine).map(machine => ({ id: machine.entity_id, traits: traitsOfMachine(traits, machine.entity_id.id) }));
    type PlannedMachine = typeof machines[number];
    const machine_by_id = new Map(machines.map(machine => [machine.id.id, machine]));
    const taken = new Map<string, number>();
    for (const machine of machines) {
        const product = machine.traits.yield.results[0];
        if (product.product_kind === "fluid" && sameItem(product.item, target.machine_production_rate.item)) {
            taken.set(machine.id.id, product.expected_per_craft / seconds.toDecimal());
        }
    }
    // a machine that places its results itself into a container: what is taken out of the container is what it made
    const placing = new Map<string, PlannedMachine[]>();
    for (const machine of machines) {
        const placed_into = machine.traits.placement?.target ?? null;
        if (placed_into !== null) pushTo(placing, placed_into, machine);
    }
    // several that place into one container: what is taken out does not tell them apart, so each makes its part of the plan.
    // Only the plan of a destroyed target has these parts. For an item made it asks nothing of such machines, and the last one
    // is given all that is taken
    const planned_made = plannedMadeOf(cycle);
    const shared = new Set<string>();
    for (const [container, placers] of placing) {
        if (planned_made === undefined || placers.length < 2 || machine_by_id.has(container)) continue;
        shared.add(container);
        for (const { id } of placers) taken.set(id.id, planned_made.get(id.id)?.divide(seconds).toDecimal() ?? 0);
    }
    for (const transfer of cycle.entity_transfer_map.values()) {
        if (!Entity.isInserter(transfer.entity)) continue;
        const from = registry.getEntityByIdOrThrow(transfer.entity.source.entity_id);
        const source = Entity.isMachine(from) ? machine_by_id.get(from.entity_id.id) : placing.get(from.entity_id.id)?.at(-1);
        if (source === undefined || shared.has(from.entity_id.id)) continue;
        const main = source.traits.yield.results[0];
        const product = transfer.item_transfers.find(item => sameItem(item.item_name, main.item));
        if (!product) continue;
        const rate = product.transfer_count.multiply(handOfItem(traits, transfer.entity.entity_id.id, main.item))
            .divide(seconds).toDecimal();
        taken.set(source.id.id, (taken.get(source.id.id) ?? 0) + rate);
    }
    const counted = new Set<string>();
    // a machine placing into a machine (a placement edge into its ingredients) makes what that machine's crafts take
    const countPlaced = (machine: PlannedMachine): void => {
        if (counted.has(machine.id.id)) return;
        counted.add(machine.id.id);
        const placement = machine.traits.placement;
        const sink = placement?.target == null ? undefined : machine_by_id.get(placement.target);
        if (!sink) return;
        countPlaced(sink);
        const placed = placement!.per_result.findIndex(result => result.lands_in === "ingredients");
        assert(placed >= 0, `Machine ${machine.id.number} places none of its results into the ingredients of Machine ${sink.id.number}.`);
        const output = machine.traits.yield.results[placed];
        const needed = sink.traits.production.inputs.find(input => sameItem(input.item, output.item))!.per_craft;
        const crafts = (taken.get(sink.id.id) ?? 0) / sink.traits.yield.results[0].expected_per_craft;
        taken.set(machine.id.id, crafts * needed / output.expected_per_craft * machine.traits.yield.results[0].expected_per_craft);
    };
    machines.forEach(countPlaced);
    return machines.map(machine => {
        const rate = taken.get(machine.id.id) ?? 0;
        const results = machine.traits.yield.results;
        const capacity = decimalOf(results[0].per_second);
        assert(Number.isFinite(rate) && rate >= 0 && capacity > 0,
            `Cannot calculate at-target rates for Machine ${machine.id.number}.`);
        return { machine_id: machine.id.number, output_rate_per_second: rate, crafting_share: rate / capacity,
            outputs: results.map(result => ({ item_name: result.item,
                rate_per_second: decimalOf(result.per_second) * rate / capacity })) };
    });
}
