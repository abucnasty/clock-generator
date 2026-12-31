import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../../config/loader";
import { config_paths } from "../../../config/config-paths";
import { generateClockAlternatives } from "../../alternatives/alternatives";
import { rankFinishedList } from "../index";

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
        expect(prism.first_index).not.toBeNull();
        expect(prism.uncertainty).not.toBeNull();

        // Check real counts on the selected clock against hand-calculated worked-example values.
        const selected = generated.alternatives[generated.selected_index];
        expect(selected.prism_counts).not.toBeNull();
        expect(selected.prism_estimate).not.toBeNull();
        const counts = selected.prism_counts!;
        const estimate = selected.prism_estimate!;
        expect(counts.start_count).toBe(1);
        const total_wake_ups = counts.priced.input_wake_ups
            + counts.priced.output_wake_ups_assembling_machine
            + counts.priced.output_wake_ups_foundry
            + counts.priced.output_wake_ups_electromagnetic_plant
            + counts.priced.output_wake_ups_other_machine
            + counts.unpriced.container_wake_ups
            + counts.unpriced.belt_wake_ups;
        expect(total_wake_ups).toBeCloseTo(selected.assessment.wake_ups_per_minute!, 6);

        // Pin exact worked-example figures when Coordinated Sources is selected on Advanced Circuit 240.
        if (selected.id === "coordinated_sources") {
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
        }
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
});
