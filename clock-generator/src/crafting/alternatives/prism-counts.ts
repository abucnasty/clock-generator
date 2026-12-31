import type { FactorioBlueprint } from "../../blueprints/blueprint";
import type { BlueprintWire } from "../../blueprints/components";
import type { WindowCycle } from "../../common/subtick-window-cycle";
import { Entity, EntityId, type ReadableEntityRegistry } from "../../entities";
import { drillOpeningsPerMinute, type DrillWindows } from "../clock/clock-signals";
import type { PrismBorrowedCount, PrismClockCounts, PrismPartId, PrismUnpricedItemId } from "../search";
import { exactSum } from "../../common/exact-sum";
import { partHandWaitTicksOf, type InserterCounters } from "../wake-ups/inserter-counters";

export interface PrismCountInput {
    readonly entity_registry: ReadableEntityRegistry;
    readonly counters: InserterCounters | undefined;
    readonly blueprint: FactorioBlueprint;
    readonly clock_window_cycle: WindowCycle;
    readonly windows: DrillWindows;
    readonly start_count: number;
    readonly feed_gates: boolean;
}

function isNonNegativeFinite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Entity numbers of combinators wired from their own input to their own output on the same wire color (red 1<->3, green 2<->4). */
function selfFeedbackEntities(wires: readonly BlueprintWire[]): Set<number> {
    const self_feedback = new Set<number>();
    for (const [from_entity, from_connector, to_entity, to_connector] of wires) {
        if (from_entity !== to_entity) continue;
        const low = Math.min(from_connector, to_connector);
        const high = Math.max(from_connector, to_connector);
        if ((low === 1 && high === 3) || (low === 2 && high === 4)) {
            self_feedback.add(from_entity);
        }
    }
    return self_feedback;
}

/** Collect real Prism 1.0 counts for one copy with its exported clock. Returns null when required counts are missing. */
export function prismCountsOf(input: PrismCountInput): PrismClockCounts | null {
    const { entity_registry, counters, blueprint, clock_window_cycle, windows, start_count, feed_gates } = input;
    if (feed_gates || counters === undefined || !Number.isInteger(start_count) || start_count < 1) return null;
    const part_hand_waits = partHandWaitTicksOf(counters);
    if (part_hand_waits === undefined) return null;

    const inserters = new Map(entity_registry.getAll().filter(Entity.isInserter).map(it => [it.entity_id.id, it]));
    const machines = new Map(entity_registry.getAll().filter(Entity.isMachine).map(it => [it.entity_id.id, it]));
    if (counters.inserters.length !== inserters.size) return null;

    const priced_terms: Record<PrismPartId, number[]> = {
        input_wake_ups: [],
        output_wake_ups_assembling_machine: [],
        output_wake_ups_foundry: [],
        output_wake_ups_electromagnetic_plant: [],
        output_wake_ups_other_machine: [],
        extra_pickups: [],
        switches: [],
        switch_ons_at_rest: [],
        wired_inserters: [],
        deciders: [],
        counters: [],
    };
    const unpriced_terms: Record<PrismUnpricedItemId, number[]> = {
        container_wake_ups: [],
        belt_wake_ups: [],
        belt_pickups: [],
        belt_wait_ticks: [],
        part_hand_wait_ticks: [],
        clocked_drills: [],
        drill_openings: [],
    };
    const borrowed_map = new Map<string, { part: PrismBorrowedCount["part"]; prototype: string; terms: number[] }>();
    const addBorrowed = (part: PrismBorrowedCount["part"], prototype: string, amount: number) => {
        if (amount <= 0) return;
        const key = `${part}:${prototype}`;
        const existing = borrowed_map.get(key);
        if (existing === undefined) borrowed_map.set(key, { part, prototype, terms: [amount] });
        else existing.terms.push(amount);
    };

    const seen = new Set<string>();
    for (const it of counters.inserters) {
        const entity = inserters.get(it.inserter_id);
        if (entity === undefined || seen.has(it.inserter_id)) return null;
        seen.add(it.inserter_id);

        const part_hand_wait_ticks = part_hand_waits.get(it.inserter_id);
        const waiting_for_items = it.waiting_for_items;
        const waiting_for_space = it.waiting_for_space;
        if (waiting_for_items == null || waiting_for_space == null) return null;
        const values = [
            it.input_wake_ups_per_minute,
            it.output_wake_ups_per_minute,
            it.grabs_per_minute,
            it.extra_grabs_per_minute,
            waiting_for_items.ticks_per_minute,
            waiting_for_space.ticks_per_minute,
            it.switch_ons_per_minute,
            it.switch_offs_per_minute,
            it.switch_ons_at_rest_per_minute,
            part_hand_wait_ticks,
        ];
        if (!values.every(isNonNegativeFinite)) return null;

        if (it.drop_kind === "machine") priced_terms.input_wake_ups.push(it.input_wake_ups_per_minute);
        else if (it.drop_kind === "chest") unpriced_terms.container_wake_ups.push(it.input_wake_ups_per_minute);
        else unpriced_terms.belt_wake_ups.push(it.input_wake_ups_per_minute);

        if (it.pickup_kind === "machine") {
            const source = machines.get(entity.source.entity_id.id);
            if (source === undefined) return null;
            const prototype = source.metadata.prototype;
            if (prototype === "assembling-machine-3") {
                priced_terms.output_wake_ups_assembling_machine.push(it.output_wake_ups_per_minute);
            } else if (prototype !== undefined && prototype.startsWith("assembling-machine")) {
                priced_terms.output_wake_ups_assembling_machine.push(it.output_wake_ups_per_minute);
                addBorrowed("output_wake_ups_assembling_machine", prototype, it.output_wake_ups_per_minute);
            } else if (prototype === "foundry") {
                priced_terms.output_wake_ups_foundry.push(it.output_wake_ups_per_minute);
            } else if (prototype === "electromagnetic-plant") {
                priced_terms.output_wake_ups_electromagnetic_plant.push(it.output_wake_ups_per_minute);
            } else {
                priced_terms.output_wake_ups_other_machine.push(it.output_wake_ups_per_minute);
                addBorrowed("output_wake_ups_other_machine", prototype ?? "unknown-machine", it.output_wake_ups_per_minute);
            }
        } else if (it.pickup_kind === "chest") {
            unpriced_terms.container_wake_ups.push(it.output_wake_ups_per_minute);
        } else {
            unpriced_terms.belt_wake_ups.push(it.output_wake_ups_per_minute);
        }

        if (it.pickup_kind === "belt") {
            unpriced_terms.belt_pickups.push(it.grabs_per_minute);
        } else {
            priced_terms.extra_pickups.push(it.extra_grabs_per_minute);
        }

        if (it.waiting_for_items.kind === "belt") unpriced_terms.belt_wait_ticks.push(it.waiting_for_items.ticks_per_minute);
        if (it.waiting_for_space.kind === "belt") unpriced_terms.belt_wait_ticks.push(it.waiting_for_space.ticks_per_minute);

        priced_terms.switches.push(it.switch_ons_per_minute, it.switch_offs_per_minute);
        priced_terms.switch_ons_at_rest.push(it.switch_ons_at_rest_per_minute);
        unpriced_terms.part_hand_wait_ticks.push(part_hand_wait_ticks!);
    }

    const wired_inserters = new Set<number>();
    const clocked_drills = new Set<number>();
    const self_feedback = selfFeedbackEntities(blueprint.wires ?? []);
    let main_counters = 0;
    let counter_combinators = 0;
    let other_combinators = 0;
    for (const entity of blueprint.entities) {
        const tag = entity.tags?.clock_generator;
        for (const number of tag?.inserters ?? []) wired_inserters.add(number);
        for (const number of tag?.drills ?? []) clocked_drills.add(number);
        if (entity.name === "decider-combinator") {
            const is_window = (tag?.inserters?.length ?? 0) > 0 || (tag?.drills?.length ?? 0) > 0;
            if (tag?.generator !== undefined) {
                main_counters++;
                counter_combinators++;
            } else if (!is_window && self_feedback.has(entity.entity_number)) {
                counter_combinators++;
            } else {
                other_combinators++;
            }
        } else if (entity.name === "arithmetic-combinator") {
            other_combinators++;
        } else if (entity.name !== "constant-combinator") {
            return null;
        }
    }
    if (main_counters < 1) return null;

    for (const number of clocked_drills) {
        const openings = drillOpeningsPerMinute(EntityId.forDrill(number).id, windows, clock_window_cycle);
        if (!isNonNegativeFinite(openings)) return null;
        unpriced_terms.drill_openings.push(openings);
    }

    const priced: Record<PrismPartId, number> = {
        input_wake_ups: exactSum(priced_terms.input_wake_ups),
        output_wake_ups_assembling_machine: exactSum(priced_terms.output_wake_ups_assembling_machine),
        output_wake_ups_foundry: exactSum(priced_terms.output_wake_ups_foundry),
        output_wake_ups_electromagnetic_plant: exactSum(priced_terms.output_wake_ups_electromagnetic_plant),
        output_wake_ups_other_machine: exactSum(priced_terms.output_wake_ups_other_machine),
        extra_pickups: exactSum(priced_terms.extra_pickups),
        switches: exactSum(priced_terms.switches),
        switch_ons_at_rest: exactSum(priced_terms.switch_ons_at_rest),
        wired_inserters: wired_inserters.size,
        deciders: other_combinators,
        counters: counter_combinators,
    };
    const unpriced: Record<PrismUnpricedItemId, number> = {
        container_wake_ups: exactSum(unpriced_terms.container_wake_ups),
        belt_wake_ups: exactSum(unpriced_terms.belt_wake_ups),
        belt_pickups: exactSum(unpriced_terms.belt_pickups),
        belt_wait_ticks: exactSum(unpriced_terms.belt_wait_ticks),
        part_hand_wait_ticks: exactSum(unpriced_terms.part_hand_wait_ticks),
        clocked_drills: clocked_drills.size,
        drill_openings: exactSum(unpriced_terms.drill_openings),
    };
    const borrowed: PrismBorrowedCount[] = [...borrowed_map.values()]
        .map(({ part, prototype, terms }) => ({ part, prototype, count_per_minute: exactSum(terms) }))
        .sort((a, b) => a.prototype.localeCompare(b.prototype));
    return { priced, unpriced, borrowed, start_count };
}
