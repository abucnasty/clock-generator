import { describe, expect, it } from "vitest";
import type { FactorioBlueprint } from "../../blueprints/blueprint";
import type { BlueprintWire } from "../../blueprints/components";
import { ConfigSchema } from "../../config";
import { itemRef } from "../../data/item-ref";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { rememberPartHandWaitTicks, type InserterCount, type InserterCounters } from "../wake-ups/inserter-counters";
import { estimatePrismClock, rankFinishedList } from "../search";
import { prismCountsOf } from "./prism-counts";

const plate = itemRef("iron-plate");
const gear = itemRef("iron-gear-wheel");

function inserterCount(id: string, patch: Partial<InserterCount> = {}): InserterCount {
    return {
        inserter_id: id,
        pickup_kind: "machine",
        drop_kind: "belt",
        input_wake_ups_per_minute: 0,
        output_wake_ups_per_minute: 0,
        working_ticks_per_minute: 100,
        waiting_for_items: { end: "source", kind: "machine", ticks_per_minute: 0 },
        waiting_for_space: { end: "sink", kind: "belt", ticks_per_minute: 0 },
        grabs_per_minute: 100,
        swings_per_minute: 100,
        part_hand_swings_per_minute: 0,
        extra_grabs_per_minute: 0,
        switch_ons_per_minute: 50,
        switch_offs_per_minute: 50,
        switch_ons_at_rest_per_minute: 40,
        switch_ons_moving_per_minute: 10,
        network_width: 1,
        ...patch,
    };
}

function makeBlueprint(
    entities: { entity_number?: number; name: string; tags?: { clock_generator?: { generator?: unknown; inserters?: number[]; drills?: number[] } } }[],
    wires: BlueprintWire[] = [],
): FactorioBlueprint {
    return {
        entities: entities.map((entity, index) => ({ entity_number: index + 1, ...entity })),
        wires,
    } as unknown as FactorioBlueprint;
}

describe("prismCountsOf", () => {
    it("separates machine output prototypes, borrowed prices, belt and container wakeups, switches, wiring and drills", () => {
        const config = ConfigSchema.parse({
            setpoint: { item: gear, items_per_second: 1, copies: 1 },
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ id: 1, ingredient: plate, stack_size: 4 }, { id: 2, ingredient: gear, stack_size: 4 }] }],
            chests: [{ id: 1, type: "car" }],
            machines: [
                { id: 1, recipe: gear, prototype: "assembling-machine-2", quality: "normal", crafting_speed: 1, productivity: 0 },
                { id: 2, recipe: gear, prototype: "chemical-plant", quality: "normal", crafting_speed: 1, productivity: 0 },
            ],
            inserters: [
                { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4, filters: [plate] },
                { source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 4, filters: [gear] },
                { source: { type: "machine", id: 2 }, sink: { type: "belt", id: 1 }, stack_size: 4, filters: [gear] },
            ],
            drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: itemRef("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: "chest", id: 1 } }] },
        });
        const entity_registry = createEntityRegistryFromConfig(config);
        const counters: InserterCounters = {
            ticks: 3600,
            wired_inserters: 2,
            unwired_inserters: 1,
            copies: 1,
            deciders: 2,
            inserters: [
                inserterCount("inserter:1", {
                    pickup_kind: "belt",
                    drop_kind: "machine",
                    input_wake_ups_per_minute: 720,
                    output_wake_ups_per_minute: 12,
                    grabs_per_minute: 300,
                    extra_grabs_per_minute: 99,
                    waiting_for_items: { end: "source", kind: "belt", ticks_per_minute: 240 },
                    part_hand_swings_per_minute: 45,
                    switch_ons_per_minute: 60,
                    switch_offs_per_minute: 60,
                    switch_ons_at_rest_per_minute: 50,
                }),
                inserterCount("inserter:2", {
                    pickup_kind: "machine",
                    drop_kind: "chest",
                    input_wake_ups_per_minute: 18,
                    output_wake_ups_per_minute: 90,
                    extra_grabs_per_minute: 24,
                    switch_ons_per_minute: 30,
                    switch_offs_per_minute: 30,
                    switch_ons_at_rest_per_minute: 20,
                }),
                inserterCount("inserter:3", {
                    pickup_kind: "machine",
                    drop_kind: "belt",
                    input_wake_ups_per_minute: 6,
                    output_wake_ups_per_minute: 180,
                    extra_grabs_per_minute: 10,
                    waiting_for_space: { end: "sink", kind: "belt", ticks_per_minute: 40 },
                    switch_ons_per_minute: 0,
                    switch_offs_per_minute: 0,
                    switch_ons_at_rest_per_minute: 0,
                }),
            ],
        };
        rememberPartHandWaitTicks(counters, new Map([["inserter:1", 30], ["inserter:2", 0], ["inserter:3", 0]]));
        const blueprint = makeBlueprint([
            { name: "decider-combinator", tags: { clock_generator: { generator: { version: "1" } } } },
            { name: "constant-combinator" },
            { name: "arithmetic-combinator" },
            { name: "decider-combinator" },
            { name: "decider-combinator", tags: { clock_generator: { inserters: [1, 2] } } },
            { name: "decider-combinator", tags: { clock_generator: { drills: [1] } } },
        ]);
        const counts = prismCountsOf({
            entity_registry,
            counters,
            blueprint,
            clock_window_cycle: 120,
            windows: { clock_windows: { "drill:1": [{ start: 10, end: 20 }] } },
            start_count: 12,
            feed_gates: false,
        })!;
        expect(counts.start_count).toBe(12);
        expect(counts.priced).toEqual({
            input_wake_ups: 720,
            output_wake_ups_assembling_machine: 90,
            output_wake_ups_foundry: 0,
            output_wake_ups_electromagnetic_plant: 0,
            output_wake_ups_other_machine: 180,
            extra_pickups: 34, // belt pickup extra_grabs excluded; 24 + 10
            switches: 180, // (60+60) + (30+30)
            switch_ons_at_rest: 70, // 50 + 20
            wired_inserters: 2,
            deciders: 4, // 1 arithmetic + 1 lock filter + 2 window deciders (constant lock costs 0)
            counters: 1,
        });
        expect(counts.unpriced).toEqual({
            container_wake_ups: 18,
            belt_wake_ups: 18, // 12 source belt + 6 sink belt
            belt_pickups: 300,
            belt_wait_ticks: 280, // 240 source belt + 40 sink belt
            part_hand_wait_ticks: 30,
            clocked_drills: 1,
            drill_openings: 30, // 1 opening per 120 ticks = 30/min
        });
        expect(counts.borrowed).toEqual([
            { part: "output_wake_ups_assembling_machine", prototype: "assembling-machine-2", count_per_minute: 90 },
            { part: "output_wake_ups_other_machine", prototype: "chemical-plant", count_per_minute: 180 },
        ]);

        // Missing data (feed gates, missing counters, or unknown blueprint entity) returns null.
        expect(prismCountsOf({
            entity_registry,
            counters,
            blueprint,
            clock_window_cycle: 120,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: true,
        })).toBeNull();
        expect(prismCountsOf({
            entity_registry,
            counters: undefined,
            blueprint,
            clock_window_cycle: 120,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })).toBeNull();

        // Unknown part-hand wait count (missing attachment or NaN) yields null rather than coercing to zero.
        const unattached: InserterCounters = { ...counters };
        expect(prismCountsOf({
            entity_registry,
            counters: unattached,
            blueprint,
            clock_window_cycle: 120,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })).toBeNull();
        const missing_part_hand: InserterCounters = { ...counters };
        rememberPartHandWaitTicks(missing_part_hand, new Map([["inserter:1", Number.NaN], ["inserter:2", 0], ["inserter:3", 0]]));
        expect(prismCountsOf({
            entity_registry,
            counters: missing_part_hand,
            blueprint,
            clock_window_cycle: 120,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })).toBeNull();

        // Missing nested wait objects (items or space) return null without throwing or assuming zero.
        for (const omitted of ["waiting_for_items", "waiting_for_space"] as const) {
            const partial: InserterCounters = {
                ...counters,
                inserters: counters.inserters.map((it, i) => {
                    if (i !== 0) return it;
                    const copy = { ...it } as Record<string, unknown>;
                    delete copy[omitted];
                    return copy as unknown as InserterCount;
                }),
            };
            rememberPartHandWaitTicks(partial, new Map([["inserter:1", 30], ["inserter:2", 0], ["inserter:3", 0]]));
            expect(prismCountsOf({
                entity_registry,
                counters: partial,
                blueprint,
                clock_window_cycle: 120,
                windows: { clock_windows: {} },
                start_count: 1,
                feed_gates: false,
            })).toBeNull();
        }
    });

    it("counts independent self-wired fuel counters as counters while keeping lock filters as deciders", () => {
        const config = ConfigSchema.parse({
            setpoint: { item: gear, items_per_second: 1, copies: 1 },
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ id: 1, ingredient: plate, stack_size: 4 }, { id: 2, ingredient: gear, stack_size: 4 }] }],
            machines: [{ id: 1, recipe: gear, prototype: "assembling-machine-3", quality: "normal", crafting_speed: 1, productivity: 0 }],
            inserters: [{ source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4, filters: [plate] }],
        });
        const entity_registry = createEntityRegistryFromConfig(config);
        const counters: InserterCounters = {
            ticks: 3600,
            wired_inserters: 1,
            unwired_inserters: 0,
            copies: 1,
            deciders: 1,
            inserters: [inserterCount("inserter:1", { pickup_kind: "belt", drop_kind: "machine" })],
        };
        rememberPartHandWaitTicks(counters, new Map([["inserter:1", 0]]));
        const blueprint = makeBlueprint([
            { entity_number: 1, name: "decider-combinator", tags: { clock_generator: { generator: { version: "1" } } } },
            { entity_number: 2, name: "constant-combinator" },
            { entity_number: 3, name: "decider-combinator" }, // main lock filter
            { entity_number: 4, name: "decider-combinator", tags: { clock_generator: { inserters: [1] } } },
            { entity_number: 5, name: "decider-combinator" }, // separate fuel counter (green self-feedback)
            { entity_number: 6, name: "decider-combinator" }, // fuel lock filter (not self-wired)
            { entity_number: 7, name: "decider-combinator" }, // separate fuel counter (red self-feedback)
        ], [
            [1, 2, 1, 4], // main counter green feedback
            [5, 2, 5, 4], // fuel counter 1 green feedback
            [5, 4, 6, 2], // fuel counter 1 -> fuel filter input
            [7, 3, 7, 1], // fuel counter 2 red feedback
        ]);
        const counts = prismCountsOf({
            entity_registry,
            counters,
            blueprint,
            clock_window_cycle: 120,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })!;
        expect(counts.priced.counters).toBe(3); // main counter + 2 separate fuel counters
        expect(counts.priced.deciders).toBe(3); // main filter + window decider + fuel filter
    });

    it("aggregates per-inserter rates independently of order so equal sums tie and fall back to Axiom", () => {
        const config = ConfigSchema.parse({
            setpoint: { item: gear, items_per_second: 1, copies: 1 },
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ id: 1, ingredient: plate, stack_size: 4 }, { id: 2, ingredient: gear, stack_size: 4 }] }],
            machines: [{ id: 1, recipe: gear, prototype: "assembling-machine-3", quality: "normal", crafting_speed: 1, productivity: 0 }],
            inserters: [
                { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4, filters: [plate] },
                { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4, filters: [plate] },
                { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 4, filters: [plate] },
            ],
        });
        const entity_registry = createEntityRegistryFromConfig(config);
        const blueprint = makeBlueprint([
            { entity_number: 1, name: "decider-combinator", tags: { clock_generator: { generator: { version: "1" } } } },
            { entity_number: 2, name: "decider-combinator", tags: { clock_generator: { inserters: [1, 2, 3] } } },
        ], [[1, 2, 1, 4]]);
        const rates = (wakes: number[]): InserterCounters => {
            const counters: InserterCounters = {
                ticks: 660,
                wired_inserters: 3,
                unwired_inserters: 0,
                copies: 1,
                deciders: 1,
                inserters: wakes.map((n, index) => inserterCount(`inserter:${index + 1}`, {
                    pickup_kind: "belt",
                    drop_kind: "machine",
                    input_wake_ups_per_minute: n * 3600 / 660,
                    grabs_per_minute: 0,
                    switch_ons_per_minute: 0,
                    switch_offs_per_minute: 0,
                    switch_ons_at_rest_per_minute: 0,
                })),
            };
            rememberPartHandWaitTicks(counters, new Map(wakes.map((_, index) => [`inserter:${index + 1}`, 0])));
            return counters;
        };
        const fwd_counts = prismCountsOf({
            entity_registry,
            counters: rates([3, 5, 8]),
            blueprint,
            clock_window_cycle: 660,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })!;
        const rev_counts = prismCountsOf({
            entity_registry,
            counters: rates([8, 5, 3]),
            blueprint,
            clock_window_cycle: 660,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })!;
        const fwd_estimate = estimatePrismClock(fwd_counts)!;
        const rev_estimate = estimatePrismClock(rev_counts)!;
        expect(fwd_counts.priced.input_wake_ups).toBe(rev_counts.priced.input_wake_ups);
        expect(fwd_estimate.ns_per_tick).toBe(rev_estimate.ns_per_tick);

        const base_ranking = {
            holds: true,
            holds_expected_output: true,
            meets_target_rate: true,
            rate_off_target: 0,
            has_enable_windows: true,
            distance_from_setpoint: 0,
            wake_ups_per_minute: 16 * 3600 / 660,
            disturbance_recovery: "survives" as const,
            window_cycle_ticks: 660,
            window_count: 3,
        };
        const ranked = rankFinishedList([
            { ranking: { ...base_ranking, signals_per_minute: 10 }, prism_estimate: fwd_estimate },
            { ranking: { ...base_ranking, signals_per_minute: 20 }, prism_estimate: rev_estimate },
        ], "prism-1-0");
        expect(ranked.order).toEqual([0, 1]);
        expect(ranked.reasons).toEqual(["signals"]);

        // Equal wakeup totals split differently across arms over 660 ticks ([1, 2, 29] vs [0, 0, 32]) also tie exactly.
        const two_decider_blueprint = makeBlueprint([
            { entity_number: 1, name: "decider-combinator", tags: { clock_generator: { generator: { version: "1" } } } },
            { entity_number: 2, name: "decider-combinator" },
            { entity_number: 3, name: "decider-combinator", tags: { clock_generator: { inserters: [1, 2, 3] } } },
        ], [[1, 2, 1, 4]]);
        const splitCounters = (wakes: number[]): InserterCounters => {
            const counters: InserterCounters = {
                ticks: 660,
                wired_inserters: 3,
                unwired_inserters: 0,
                copies: 1,
                deciders: 2,
                inserters: wakes.map((n, index) => inserterCount(`inserter:${index + 1}`, {
                    pickup_kind: "belt",
                    drop_kind: "machine",
                    input_wake_ups_per_minute: n * 3600 / 660,
                    grabs_per_minute: 0,
                    switch_ons_per_minute: 3 * 3600 / 660,
                    switch_offs_per_minute: 3 * 3600 / 660,
                    switch_ons_at_rest_per_minute: 3 * 3600 / 660,
                })),
            };
            rememberPartHandWaitTicks(counters, new Map(wakes.map((_, index) => [`inserter:${index + 1}`, 0])));
            return counters;
        };
        const split_a_counts = prismCountsOf({
            entity_registry,
            counters: splitCounters([1, 2, 29]),
            blueprint: two_decider_blueprint,
            clock_window_cycle: 660,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })!;
        const split_b_counts = prismCountsOf({
            entity_registry,
            counters: splitCounters([0, 0, 32]),
            blueprint: two_decider_blueprint,
            clock_window_cycle: 660,
            windows: { clock_windows: {} },
            start_count: 1,
            feed_gates: false,
        })!;
        const split_a = estimatePrismClock(structuredClone(split_a_counts))!;
        const split_b = estimatePrismClock(JSON.parse(JSON.stringify(split_b_counts)))!;
        expect(split_a.ns_per_tick).toBe(split_b.ns_per_tick);
        const split_ranked = rankFinishedList([
            { ranking: { ...base_ranking, wake_ups_per_minute: 32 * 3600 / 660, signals_per_minute: 10 }, prism_estimate: { ...split_a } },
            { ranking: { ...base_ranking, wake_ups_per_minute: 32 * 3600 / 660, signals_per_minute: 10 }, prism_estimate: structuredClone(split_b) },
        ], "prism-1-0");
        expect(split_ranked.order).toEqual([0, 1]);
        expect(split_ranked.reasons).toEqual(["listing"]);
    });
});
