import type { FactorioBlueprint } from "../../blueprints/blueprint";
import { roundedDownWindowCycleTicks, subtickClockForWindowCycle, windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { Entity, EntityId, type ReadableEntityRegistry } from "../../entities";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import type { WindowRange } from "../run-log/timetable";
import type { PrismBorrowedCount, PrismClockCounts, PrismPartId, PrismUnpricedItemId } from "../search";
import type { InserterCounters } from "../wake-ups/inserter-counters";

const TICKS_PER_MINUTE = 3600;

export interface PrismCountInput {
    readonly entity_registry: ReadableEntityRegistry;
    readonly counters: InserterCounters | undefined;
    readonly blueprint: FactorioBlueprint;
    readonly clock_window_cycle: WindowCycle;
    readonly windows: Pick<BlueprintGenerationResult, "clock_windows" | "unplanned_inserter_clocks">;
    readonly start_count: number;
    readonly feed_gates: boolean;
}

function isNonNegativeFinite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function openingsPerMinute(ranges: readonly WindowRange[], window_cycle: WindowCycle): number {
    const cycle_ticks = windowCycleTicks(window_cycle);
    const exact = typeof window_cycle === "number" ? undefined : window_cycle;
    const { window_cycle_ticks: positions, scale } = subtickClockForWindowCycle(cycle_ticks, exact)
        ?? { window_cycle_ticks: roundedDownWindowCycleTicks(cycle_ticks, exact), scale: 1 };
    if (positions <= 0) return 0;
    const open = new Uint8Array(positions);
    for (const { start, end } of ranges) {
        open.fill(1, Math.ceil(start * scale - 1e-6), Math.floor(end * scale + 1e-6) + 1);
    }
    const openings = open.reduce((sum, is_open, at) => sum + (is_open === 1 && open[(at - scale + positions) % positions] === 0 ? 1 : 0), 0);
    return openings * TICKS_PER_MINUTE / positions;
}

function drillOpeningsPerMinute(
    drill_id: string,
    { clock_windows, unplanned_inserter_clocks }: PrismCountInput["windows"],
    clock_window_cycle: WindowCycle,
): number {
    const own = unplanned_inserter_clocks?.[drill_id];
    return own?.own_clock
        ? openingsPerMinute(own.windows ?? [own.window], own.modulus)
        : openingsPerMinute(clock_windows[drill_id] ?? [], clock_window_cycle);
}

/** Collect real Prism 1.0 counts for one copy with its exported clock. Returns null when required counts are missing. */
export function prismCountsOf(input: PrismCountInput): PrismClockCounts | null {
    const { entity_registry, counters, blueprint, clock_window_cycle, windows, start_count, feed_gates } = input;
    if (feed_gates || counters === undefined || !Number.isInteger(start_count) || start_count < 1) return null;

    const inserters = new Map(entity_registry.getAll().filter(Entity.isInserter).map(it => [it.entity_id.id, it]));
    const machines = new Map(entity_registry.getAll().filter(Entity.isMachine).map(it => [it.entity_id.id, it]));
    if (counters.inserters.length !== inserters.size) return null;

    const priced: Record<PrismPartId, number> = {
        input_wake_ups: 0,
        output_wake_ups_assembling_machine: 0,
        output_wake_ups_foundry: 0,
        output_wake_ups_electromagnetic_plant: 0,
        output_wake_ups_other_machine: 0,
        extra_pickups: 0,
        switches: 0,
        switch_ons_at_rest: 0,
        wired_inserters: 0,
        deciders: 0,
        counters: 0,
    };
    const unpriced: Record<PrismUnpricedItemId, number> = {
        container_wake_ups: 0,
        belt_wake_ups: 0,
        belt_pickups: 0,
        belt_wait_ticks: 0,
        part_hand_wait_ticks: 0,
        clocked_drills: 0,
        drill_openings: 0,
    };
    const borrowed_map = new Map<string, { part: PrismBorrowedCount["part"]; prototype: string; count_per_minute: number }>();
    const addBorrowed = (part: PrismBorrowedCount["part"], prototype: string, amount: number) => {
        if (amount <= 0) return;
        const key = `${part}:${prototype}`;
        const existing = borrowed_map.get(key);
        if (existing === undefined) borrowed_map.set(key, { part, prototype, count_per_minute: amount });
        else existing.count_per_minute += amount;
    };

    const seen = new Set<string>();
    for (const it of counters.inserters) {
        const entity = inserters.get(it.inserter_id);
        if (entity === undefined || seen.has(it.inserter_id)) return null;
        seen.add(it.inserter_id);

        const values = [
            it.input_wake_ups_per_minute,
            it.output_wake_ups_per_minute,
            it.grabs_per_minute,
            it.extra_grabs_per_minute,
            it.waiting_for_items.ticks_per_minute,
            it.waiting_for_space.ticks_per_minute,
            it.switch_ons_per_minute,
            it.switch_offs_per_minute,
            it.switch_ons_at_rest_per_minute,
            it.part_hand_wait_ticks_per_minute,
        ];
        if (!values.every(isNonNegativeFinite)) return null;

        if (it.drop_kind === "machine") priced.input_wake_ups += it.input_wake_ups_per_minute;
        else if (it.drop_kind === "chest") unpriced.container_wake_ups += it.input_wake_ups_per_minute;
        else unpriced.belt_wake_ups += it.input_wake_ups_per_minute;

        if (it.pickup_kind === "machine") {
            const source = machines.get(entity.source.entity_id.id);
            if (source === undefined) return null;
            const prototype = source.metadata.prototype;
            if (prototype === "assembling-machine-3") {
                priced.output_wake_ups_assembling_machine += it.output_wake_ups_per_minute;
            } else if (prototype !== undefined && prototype.startsWith("assembling-machine")) {
                priced.output_wake_ups_assembling_machine += it.output_wake_ups_per_minute;
                addBorrowed("output_wake_ups_assembling_machine", prototype, it.output_wake_ups_per_minute);
            } else if (prototype === "foundry") {
                priced.output_wake_ups_foundry += it.output_wake_ups_per_minute;
            } else if (prototype === "electromagnetic-plant") {
                priced.output_wake_ups_electromagnetic_plant += it.output_wake_ups_per_minute;
            } else {
                priced.output_wake_ups_other_machine += it.output_wake_ups_per_minute;
                addBorrowed("output_wake_ups_other_machine", prototype ?? "unknown-machine", it.output_wake_ups_per_minute);
            }
        } else if (it.pickup_kind === "chest") {
            unpriced.container_wake_ups += it.output_wake_ups_per_minute;
        } else {
            unpriced.belt_wake_ups += it.output_wake_ups_per_minute;
        }

        if (it.pickup_kind === "belt") {
            unpriced.belt_pickups += it.grabs_per_minute;
        } else {
            priced.extra_pickups += it.extra_grabs_per_minute;
        }

        if (it.waiting_for_items.kind === "belt") unpriced.belt_wait_ticks += it.waiting_for_items.ticks_per_minute;
        if (it.waiting_for_space.kind === "belt") unpriced.belt_wait_ticks += it.waiting_for_space.ticks_per_minute;

        priced.switches += it.switch_ons_per_minute + it.switch_offs_per_minute;
        priced.switch_ons_at_rest += it.switch_ons_at_rest_per_minute;
        unpriced.part_hand_wait_ticks += it.part_hand_wait_ticks_per_minute;
    }

    const wired_inserters = new Set<number>();
    const clocked_drills = new Set<number>();
    let counter_combinators = 0;
    let other_combinators = 0;
    for (const entity of blueprint.entities) {
        const tag = entity.tags?.clock_generator;
        for (const number of tag?.inserters ?? []) wired_inserters.add(number);
        for (const number of tag?.drills ?? []) clocked_drills.add(number);
        if (entity.name === "decider-combinator") {
            if (tag?.generator !== undefined) counter_combinators++;
            else other_combinators++;
        } else if (entity.name === "arithmetic-combinator") {
            other_combinators++;
        } else if (entity.name !== "constant-combinator") {
            return null;
        }
    }
    if (counter_combinators < 1) return null;

    priced.counters = counter_combinators;
    priced.deciders = other_combinators;
    priced.wired_inserters = wired_inserters.size;
    unpriced.clocked_drills = clocked_drills.size;
    for (const number of clocked_drills) {
        const openings = drillOpeningsPerMinute(EntityId.forDrill(number).id, windows, clock_window_cycle);
        if (!isNonNegativeFinite(openings)) return null;
        unpriced.drill_openings += openings;
    }

    const borrowed = [...borrowed_map.values()].sort((a, b) => a.prototype.localeCompare(b.prototype));
    return { priced, unpriced, borrowed, start_count };
}
