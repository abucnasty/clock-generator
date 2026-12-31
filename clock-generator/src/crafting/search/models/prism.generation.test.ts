import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../../config/loader";
import { config_paths } from "../../../config/config-paths";
import { gearSetpoint } from "../../../../tests/configs/fractional-setpoint";
import { generateClockAlternatives } from "../../alternatives/alternatives";
import { planClockAlternatives } from "../../alternatives/alternatives-plan";
import { prismCountsOf } from "../../alternatives/prism-counts";
import { generateClockForConfig } from "../../generate/generate-clock";
import { createEntityRegistryFromConfig } from "../../sequence/config-registry";
import { estimatePrismClock, rankFinishedList } from "../index";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

describe("Prism 1.0 on real generated clock lists", () => {
    it("sorts a representative generated list both ways and matches worked-example counts for Advanced Circuit 240", async () => {
        const config = await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240);
        const generated = generateClockAlternatives(config, { logger: quiet });
        expect(generated.ranking_model).toBe("axiom-1-0");
        expect(generated.alternatives.length).toBeGreaterThan(1);

        const before = JSON.stringify(generated.alternatives.map(a => ({ id: a.id, ranking: a.ranking, assessment: a.assessment })));
        const axiom = rankFinishedList(generated.alternatives, "axiom-1-0");
        const prism = rankFinishedList(generated.alternatives, "prism-1-0");
        expect(JSON.stringify(generated.alternatives.map(a => ({ id: a.id, ranking: a.ranking, assessment: a.assessment })))).toBe(before);

        expect(axiom.order).toEqual(generated.order);
        expect(axiom.first_index).toBe(generated.selected_index);
        expect(generated.alternatives[generated.selected_index].id).toBe("backward_scheduling");
        expect(prism.first_index).not.toBeNull();
        expect(prism.uncertainty).not.toBeNull();

        // Find Coordinated Sources unconditionally and assert its real counts against the worked example.
        const coordinated_index = generated.alternatives.findIndex(a => a.id === "coordinated_sources");
        expect(coordinated_index).toBeGreaterThanOrEqual(0);
        expect(prism.first_index).toBe(coordinated_index);
        const coordinated = generated.alternatives[coordinated_index];
        expect(coordinated.prism_counts).not.toBeNull();
        expect(coordinated.prism_estimate).not.toBeNull();
        const counts = coordinated.prism_counts!;
        const estimate = coordinated.prism_estimate!;
        expect(counts.start_count).toBe(1);
        const total_wake_ups = counts.priced.input_wake_ups
            + counts.priced.output_wake_ups_assembling_machine
            + counts.priced.output_wake_ups_foundry
            + counts.priced.output_wake_ups_electromagnetic_plant
            + counts.priced.output_wake_ups_other_machine
            + counts.unpriced.container_wake_ups
            + counts.unpriced.belt_wake_ups;
        expect(total_wake_ups).toBeCloseTo(coordinated.assessment.wake_ups_per_minute!, 6);

        expect(counts.priced.input_wake_ups).toBeCloseTo(1200 / 11, 4);
        expect(counts.priced.output_wake_ups_electromagnetic_plant).toBeCloseTo(2700 / 11, 4);
        expect(counts.priced.extra_pickups).toBeCloseTo(2700 / 11, 4);
        expect(counts.priced.switches).toBeCloseTo(10950 / 11, 4);
        expect(counts.priced.switch_ons_at_rest).toBeCloseTo(375, 4);
        expect(counts.priced.wired_inserters).toBe(9);
        expect(counts.priced.deciders).toBe(7);
        expect(counts.priced.counters).toBe(1);
        expect(counts.unpriced.belt_wake_ups).toBeCloseTo(150 / 11, 4);
        expect(counts.unpriced.belt_pickups).toBeCloseTo(10800 / 11, 4);
        expect(counts.unpriced.belt_wait_ticks).toBeCloseTo(14925 / 11, 4);
        expect(counts.unpriced.part_hand_wait_ticks).toBeCloseTo(3750 / 11, 4);
        expect(estimate.ns_per_tick).toBeCloseTo(138.782954545, 3);
        expect(prism.uncertainty!.uncertain).toBe(true);
        expect(prism.uncertainty!.price_uncertain).toBe(true);
        expect(prism.uncertainty!.disputed_prices).toEqual(["extra_pickups", "deciders"]);
        expect(prism.uncertainty!.unpriced_differences.map(d => d.id)).toEqual([
            "belt_wake_ups",
            "belt_wait_ticks",
            "part_hand_wait_ticks",
        ]);

        // Copying or cloning an estimate must preserve exact Axiom tie-breaks, reasons, and uncertainty on real tied rows.
        const bs5 = generated.alternatives.findIndex(a => a.id === "backward_scheduling_5");
        const bs6 = generated.alternatives.findIndex(a => a.id === "backward_scheduling_6");
        expect(bs5).toBeGreaterThanOrEqual(0);
        expect(bs6).toBeGreaterThanOrEqual(0);
        const bs5_pos = prism.order.indexOf(bs5);
        const bs6_pos = prism.order.indexOf(bs6);
        expect(bs5_pos).toBeLessThan(bs6_pos);
        expect(bs6_pos).toBe(bs5_pos + 1);
        expect(prism.reasons[bs5_pos]).not.toBe("estimate");
        const copied_one = generated.alternatives.map((alt, idx) =>
            idx === bs6 ? { ...alt, prism_estimate: alt.prism_estimate ? { ...alt.prism_estimate } : null } : alt,
        );
        const ranked_copied = rankFinishedList(copied_one, "prism-1-0");
        expect(ranked_copied.order).toEqual(prism.order);
        expect(ranked_copied.reasons).toEqual(prism.reasons);
        expect(ranked_copied.uncertainty).toEqual(prism.uncertainty);
        const plain_rows = generated.alternatives.map(a => ({ ranking: a.ranking, prism_estimate: a.prism_estimate }));
        for (const cloned of [structuredClone(plain_rows), JSON.parse(JSON.stringify(plain_rows)) as typeof plain_rows]) {
            const ranked_cloned = rankFinishedList(cloned, "prism-1-0");
            expect(ranked_cloned.order).toEqual(prism.order);
            expect(ranked_cloned.reasons).toEqual(prism.reasons);
            expect(ranked_cloned.uncertainty).toEqual(prism.uncertainty);
        }
        // Re-estimating from copied/cloned PrismClockCounts must also preserve exact estimates, order, reasons, and uncertainty.
        const reestimated_rows = generated.alternatives.map(a => ({
            ranking: a.ranking,
            prism_estimate: a.prism_counts ? estimatePrismClock(JSON.parse(JSON.stringify(a.prism_counts))) : null,
        }));
        const ranked_reestimated = rankFinishedList(reestimated_rows, "prism-1-0");
        expect(ranked_reestimated.order).toEqual(prism.order);
        expect(ranked_reestimated.reasons).toEqual(prism.reasons);
        expect(ranked_reestimated.uncertainty).toEqual(prism.uncertainty);
    });

    it("averages full Prism counts across the exact same starts Axiom uses on a multi-start loop build", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
        const generated = generateClockAlternatives(config, { logger: quiet });
        const selected = generated.alternatives[generated.selected_index];
        const from_starts = selected.assessment.wake_ups_from_starts;
        expect(from_starts).toBeDefined();
        expect(selected.prism_counts).not.toBeNull();
        expect(selected.prism_estimate).not.toBeNull();
        const counts = selected.prism_counts!;
        expect(counts.start_count).toBe(from_starts!.places.length);
        const total_wake_ups = counts.priced.input_wake_ups
            + counts.priced.output_wake_ups_assembling_machine
            + counts.priced.output_wake_ups_foundry
            + counts.priced.output_wake_ups_electromagnetic_plant
            + counts.priced.output_wake_ups_other_machine
            + counts.unpriced.container_wake_ups
            + counts.unpriced.belt_wake_ups;
        expect(total_wake_ups).toBeCloseTo(from_starts!.mean, 6);
    });

    it("counts separate fuel clocks as counters on Rocket Fuel 60 at 54/s", async () => {
        const base = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        const slower = { ...base, setpoint: { ...base.setpoint, items_per_second: 54 } };
        const result = generateClockForConfig(slower, { logger: quiet, verify_as_built: true, fuel_consumption_view: false });
        expect(result.fuel_plan?.separate_clocks_reason).toBe("fractional_period");
        expect(result.stability_check.as_built?.counters).toBeDefined();
        const blueprint = result.subtick!.blueprint;
        const fuel_moduli = new Set(Object.values(result.unplanned_inserter_clocks!)
            .filter(clock => clock.own_clock)
            .map(clock => clock.modulus));
        expect(fuel_moduli.size).toBeGreaterThan(0);

        const counts = prismCountsOf({
            entity_registry: createEntityRegistryFromConfig(slower),
            counters: result.stability_check.as_built?.counters,
            blueprint,
            clock_window_cycle: result.simulation_duration.exact_ticks ?? result.simulation_duration.ticks,
            windows: result,
            start_count: 1,
            feed_gates: false,
        });
        expect(counts).not.toBeNull();
        const expected_counters = 1 + fuel_moduli.size;
        const active_combinators = blueprint.entities.filter(e =>
            e.name === "decider-combinator" || e.name === "arithmetic-combinator").length;
        expect(counts!.priced.counters).toBe(expected_counters);
        expect(counts!.priced.deciders).toBe(active_combinators - expected_counters);
    });

    it("leaves Prism counts and estimate null when a rounded clock was not tried on its exported period", () => {
        const config = gearSetpoint({ numerator: 24_000_000_000, denominator: 10_499_999_999 }, 4);
        const primary = planClockAlternatives(config, { logger: quiet }).primary!;
        const clock = primary.alternatives[0];
        expect(clock.rounded).toMatchObject({ window_cycle_ticks: 104, tried_on_its_window_cycle: false });
        expect(clock.result.stability_check.as_built?.counters).toBeDefined();
        expect(clock.prism_counts).toBeNull();
        expect(clock.prism_estimate).toBeNull();
    });
});
