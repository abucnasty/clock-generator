import type { FactorioBlueprint } from "../../blueprints/blueprint";
import type { BlueprintWire } from "../../blueprints/components";
import {
    decimalToRational,
    makeRational,
    rateToRational,
    rationalToNumber,
    sumRationals,
    toRationalTuple,
    type ExactRationalTuple,
    type Rational,
} from "../../common/exact-rational";
import type { WindowCycle } from "../../common/subtick-window-cycle";
import { Entity, EntityId, type ReadableEntityRegistry } from "../../entities";
import { drillOpeningsPerMinute, type DrillWindows } from "../clock/clock-signals";
import type { PrismBorrowedCount, PrismClockCounts, PrismPartId, PrismUnpricedItemId } from "../search";
import { partHandWaitTicksOf, type InserterCounters } from "../wake-ups/inserter-counters";
import { exactInserterRatesOf } from "../wake-ups/wake-ups-from-starts";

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

    const exact_start_rates = exactInserterRatesOf(counters);
    const priced_terms: Record<PrismPartId, Rational[]> = {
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
    const unpriced_terms: Record<PrismUnpricedItemId, Rational[]> = {
        container_wake_ups: [],
        belt_wake_ups: [],
        belt_pickups: [],
        belt_wait_ticks: [],
        part_hand_wait_ticks: [],
        clocked_drills: [],
        drill_openings: [],
    };
    const borrowed_map = new Map<string, { part: PrismBorrowedCount["part"]; prototype: string; terms: Rational[] }>();
    const addBorrowed = (part: PrismBorrowedCount["part"], prototype: string, amount: Rational) => {
        if (amount.num <= 0n) return;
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

        const exact = exact_start_rates?.get(it.inserter_id);
        const input_wakes_r = exact?.input_wake_ups ?? rateToRational(it.input_wake_ups_per_minute, counters.ticks);
        const output_wakes_r = exact?.output_wake_ups ?? rateToRational(it.output_wake_ups_per_minute, counters.ticks);
        const grabs_r = exact?.grabs ?? rateToRational(it.grabs_per_minute, counters.ticks);
        const extra_grabs_r = exact?.extra_grabs ?? rateToRational(it.extra_grabs_per_minute, counters.ticks);
        const wait_items_r = exact?.waiting_for_items ?? rateToRational(waiting_for_items.ticks_per_minute, counters.ticks);
        const wait_space_r = exact?.waiting_for_space ?? rateToRational(waiting_for_space.ticks_per_minute, counters.ticks);
        const switch_ons_r = exact?.switch_ons ?? rateToRational(it.switch_ons_per_minute, counters.ticks);
        const switch_offs_r = exact?.switch_offs ?? rateToRational(it.switch_offs_per_minute, counters.ticks);
        const switch_rest_r = exact?.switch_ons_at_rest ?? rateToRational(it.switch_ons_at_rest_per_minute, counters.ticks);
        const part_hand_r = exact?.part_hand_wait_ticks ?? rateToRational(part_hand_wait_ticks!, counters.ticks);

        if (it.drop_kind === "machine") priced_terms.input_wake_ups.push(input_wakes_r);
        else if (it.drop_kind === "chest") unpriced_terms.container_wake_ups.push(input_wakes_r);
        else unpriced_terms.belt_wake_ups.push(input_wakes_r);

        if (it.pickup_kind === "machine") {
            const source = machines.get(entity.source.entity_id.id);
            if (source === undefined) return null;
            const prototype = source.metadata.prototype;
            if (prototype === "assembling-machine-3") {
                priced_terms.output_wake_ups_assembling_machine.push(output_wakes_r);
            } else if (prototype !== undefined && prototype.startsWith("assembling-machine")) {
                priced_terms.output_wake_ups_assembling_machine.push(output_wakes_r);
                addBorrowed("output_wake_ups_assembling_machine", prototype, output_wakes_r);
            } else if (prototype === "foundry") {
                priced_terms.output_wake_ups_foundry.push(output_wakes_r);
            } else if (prototype === "electromagnetic-plant") {
                priced_terms.output_wake_ups_electromagnetic_plant.push(output_wakes_r);
            } else {
                priced_terms.output_wake_ups_other_machine.push(output_wakes_r);
                addBorrowed("output_wake_ups_other_machine", prototype ?? "unknown-machine", output_wakes_r);
            }
        } else if (it.pickup_kind === "chest") {
            unpriced_terms.container_wake_ups.push(output_wakes_r);
        } else {
            unpriced_terms.belt_wake_ups.push(output_wakes_r);
        }

        if (it.pickup_kind === "belt") {
            unpriced_terms.belt_pickups.push(grabs_r);
        } else {
            priced_terms.extra_pickups.push(extra_grabs_r);
        }

        if (waiting_for_items.kind === "belt") unpriced_terms.belt_wait_ticks.push(wait_items_r);
        if (waiting_for_space.kind === "belt") unpriced_terms.belt_wait_ticks.push(wait_space_r);

        priced_terms.switches.push(switch_ons_r, switch_offs_r);
        priced_terms.switch_ons_at_rest.push(switch_rest_r);
        unpriced_terms.part_hand_wait_ticks.push(part_hand_r);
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
        unpriced_terms.drill_openings.push(decimalToRational(openings));
    }

    const priced_r: Record<PrismPartId, Rational> = {
        input_wake_ups: sumRationals(priced_terms.input_wake_ups),
        output_wake_ups_assembling_machine: sumRationals(priced_terms.output_wake_ups_assembling_machine),
        output_wake_ups_foundry: sumRationals(priced_terms.output_wake_ups_foundry),
        output_wake_ups_electromagnetic_plant: sumRationals(priced_terms.output_wake_ups_electromagnetic_plant),
        output_wake_ups_other_machine: sumRationals(priced_terms.output_wake_ups_other_machine),
        extra_pickups: sumRationals(priced_terms.extra_pickups),
        switches: sumRationals(priced_terms.switches),
        switch_ons_at_rest: sumRationals(priced_terms.switch_ons_at_rest),
        wired_inserters: makeRational(BigInt(wired_inserters.size), 1n),
        deciders: makeRational(BigInt(other_combinators), 1n),
        counters: makeRational(BigInt(counter_combinators), 1n),
    };
    const priced: Record<PrismPartId, number> = {
        input_wake_ups: rationalToNumber(priced_r.input_wake_ups),
        output_wake_ups_assembling_machine: rationalToNumber(priced_r.output_wake_ups_assembling_machine),
        output_wake_ups_foundry: rationalToNumber(priced_r.output_wake_ups_foundry),
        output_wake_ups_electromagnetic_plant: rationalToNumber(priced_r.output_wake_ups_electromagnetic_plant),
        output_wake_ups_other_machine: rationalToNumber(priced_r.output_wake_ups_other_machine),
        extra_pickups: rationalToNumber(priced_r.extra_pickups),
        switches: rationalToNumber(priced_r.switches),
        switch_ons_at_rest: rationalToNumber(priced_r.switch_ons_at_rest),
        wired_inserters: wired_inserters.size,
        deciders: other_combinators,
        counters: counter_combinators,
    };
    const unpriced: Record<PrismUnpricedItemId, number> = {
        container_wake_ups: rationalToNumber(sumRationals(unpriced_terms.container_wake_ups)),
        belt_wake_ups: rationalToNumber(sumRationals(unpriced_terms.belt_wake_ups)),
        belt_pickups: rationalToNumber(sumRationals(unpriced_terms.belt_pickups)),
        belt_wait_ticks: rationalToNumber(sumRationals(unpriced_terms.belt_wait_ticks)),
        part_hand_wait_ticks: rationalToNumber(sumRationals(unpriced_terms.part_hand_wait_ticks)),
        clocked_drills: clocked_drills.size,
        drill_openings: rationalToNumber(sumRationals(unpriced_terms.drill_openings)),
    };
    const borrowed: PrismBorrowedCount[] = [...borrowed_map.values()]
        .map(({ part, prototype, terms }) => ({ part, prototype, count_per_minute: rationalToNumber(sumRationals(terms)) }))
        .sort((a, b) => a.prototype.localeCompare(b.prototype));
    const exact_priced: Record<PrismPartId, ExactRationalTuple> = {
        input_wake_ups: toRationalTuple(priced_r.input_wake_ups),
        output_wake_ups_assembling_machine: toRationalTuple(priced_r.output_wake_ups_assembling_machine),
        output_wake_ups_foundry: toRationalTuple(priced_r.output_wake_ups_foundry),
        output_wake_ups_electromagnetic_plant: toRationalTuple(priced_r.output_wake_ups_electromagnetic_plant),
        output_wake_ups_other_machine: toRationalTuple(priced_r.output_wake_ups_other_machine),
        extra_pickups: toRationalTuple(priced_r.extra_pickups),
        switches: toRationalTuple(priced_r.switches),
        switch_ons_at_rest: toRationalTuple(priced_r.switch_ons_at_rest),
        wired_inserters: toRationalTuple(priced_r.wired_inserters),
        deciders: toRationalTuple(priced_r.deciders),
        counters: toRationalTuple(priced_r.counters),
    };
    return { priced, unpriced, borrowed, start_count, exact_priced };
}
