import { readFile } from "node:fs/promises";
import path from "node:path";
import { readCommittedJson } from "../../tests/committed-data.cjs";
import { expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { FactorioDataService, FeasibilityError, generateClockAlternatives, parseConfigFromJson, recordSimulationTimeline } from "../index";
import type { ClockAlternativesResult } from "./alternatives-types";
import { runBackendCounts } from "./plan/run-backend";
import { withTickLedger, type TickLedgerRow } from "./tick-ledger";

// These fixtures pin the assessment fields from the historical public generator.
function projection(listing: ClockAlternativesResult) {
    return {
        selected_index: listing.selected_index,
        alternatives: listing.alternatives.map(({ id, verdict, assessment: { proof_ledger, priced_proof, ...assessment }, result }) => ({
            id, verdict, assessment,
            holds: result.stability_check.holds,
            duration: result.simulation_duration.ticks,
            expected: result.stability_check.expected_output_items,
            actual: result.stability_check.actual_output_items,
            as_built: result.stability_check.as_built?.actual_output_items,
            windows: result.clock_windows,
        })),
    };
}

function withElapsedRecovery(
    historical: ReturnType<typeof projection>,
    recovery_ticks: Readonly<Partial<Record<string, number>>>,
) {
    return {
        ...historical,
        alternatives: historical.alternatives.map(alternative => {
            const recovered_after_ticks = recovery_ticks[alternative.id];
            const { disturbance_trial } = alternative.assessment;
            if (recovered_after_ticks === undefined || disturbance_trial === null) return alternative;
            return {
                ...alternative,
                assessment: {
                    ...alternative.assessment,
                    disturbance_trial: { ...disturbance_trial, recovered_after_ticks },
                },
            };
        }),
    };
}

it("updates the recorded inventory limits when the same recipe data is initialized again", async () => {
    const data: FactorioData = JSON.parse(await readFile(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8"));
    FactorioDataService.initialize(data);
    const config = parseConfigFromJson(await readFile(config_paths.ELECTRIC_FURNACE_20, "utf8"));
    const limits = () => {
        const recording = recordSimulationTimeline({ config, mode: "clock", window_cycle_ticks: 120, terminal_swing_count: 2,
            windows: {}, settle_ticks: 0 });
        expect(recording.end_tick).toBe(120);
        return recording.entities.find(entity => entity.id === "machine:1")!.signals
            .filter(signal => signal.group === "inventory").map(signal => [signal.item, signal.limit]);
    };
    expect(limits()).toEqual([[itemRef("steel-plate"), 150], [itemRef("advanced-circuit"), 75], [itemRef("stone-brick"), 150], [itemRef("electric-furnace"), 15]]);
    data.recipe["electric-furnace"].energy_required = 4;
    FactorioDataService.initialize(data);
    expect(limits()).toEqual([[itemRef("steel-plate"), 180], [itemRef("advanced-circuit"), 90], [itemRef("stone-brick"), 180], [itemRef("electric-furnace"), 18]]);
});

// Historical public generation at 35a53566, on this cold config, supplied the ordered clock values below.
it("runs every public retry on the caller's current recipe data, including after reinitializing the same object", async () => {
    const [data_text, config_text] = await Promise.all([
        readFile(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8"),
        readFile(config_paths.ELECTRIC_FURNACE_20, "utf8"),
    ]);
    const expected = readCommittedJson<any>(path.join(__dirname, "fixtures/historical-public-furnace-data.json.zst"));
    const repeats = readCommittedJson<Record<"4" | "5", ReturnType<typeof projection>["alternatives"][number]>>(
        path.join(__dirname, "fixtures/public-furnace-lcm-repeats.json.zst"),
    );
    const data: FactorioData = JSON.parse(data_text);
    const recipe = data.recipe["electric-furnace"];
    const energy = recipe.energy_required;
    expect(energy).toBe(5);
    Object.defineProperty(recipe, "energy_required", { configurable: true, enumerable: true, get: () => energy });
    FactorioDataService.initialize(data);
    const config = parseConfigFromJson(config_text);
    // The ledger reads work after it finished. A fill or progress callback here would itself request the eager retry.
    let shifted: Pick<TickLedgerRow, "loop" | "runs" | "ticks">[] = [];
    const at_five = withTickLedger(count => {
        shifted = count.rows.filter(row => row.maker === "fractional" && row.purpose === "start_phase")
            .map(({ loop, runs, ticks }) => ({ loop, runs, ticks }));
    }, () => generateClockAlternatives(config));
    // These rows count executed work. The native cache credits 8,360 preparation ticks and reuses
    // one complete answer with an 8,640-tick warm-up and an 864-tick simulation.
    expect(shifted).toEqual([
        { loop: "prepare_step", runs: 48, ticks: 736 },
        { loop: "warmup_step", runs: 24, ticks: 198_720 },
        { loop: "simulate_step", runs: 24, ticks: 19_872 },
    ]);
    // The drills can also finish refilling one tick earlier after a craft starts.
    const expected_at_five = withElapsedRecovery(expected["5"], {
        takt_batches_observed: 864,
        euclidean_swings: 864,
    });
    expected_at_five.alternatives.push(repeats["5"]);
    // In the selected Takt clock, inserter 2 closes one tick earlier on six swings and inserter 6 opens eight ticks later on eight swings.
    const selected_at_five = expected_at_five.alternatives[expected_at_five.selected_index];
    selected_at_five.assessment.wake_ups_per_minute = 25 / 6;
    selected_at_five.windows = {
        ...selected_at_five.windows,
        "inserter:6": [
            { start: 9, end: 12 }, { start: 105, end: 108 }, { start: 201, end: 204 }, { start: 297, end: 300 },
            { start: 393, end: 396 }, { start: 489, end: 492 }, { start: 585, end: 588 }, { start: 681, end: 684 },
            { start: 769, end: 780 },
        ],
        "inserter:2": [
            { start: 16, end: 95 }, { start: 112, end: 191 }, { start: 208, end: 287 }, { start: 304, end: 383 },
            { start: 400, end: 479 }, { start: 496, end: 575 }, { start: 592, end: 671 }, { start: 688, end: 767 },
            { start: 784, end: 863 },
        ],
    };
    expect(projection(at_five)).toEqual(expected_at_five);
    expect(runBackendCounts()?.answered.seam).toBeGreaterThan(0);

    Object.defineProperty(recipe, "energy_required", { configurable: true, enumerable: true, writable: true, value: 4 });
    FactorioDataService.initialize(data);
    const expected_at_four = withElapsedRecovery(expected["4"], {
        takt_batches_observed: 864,
        euclidean_swings: 2592,
        coordinated_sources: 864,
    });
    // At four seconds the repeat is listed before Coordinated Sources, which still wins.
    expected_at_four.alternatives.splice(5, 0, repeats["4"]);
    expected_at_four.selected_index = 6;
    // The selected Coordinated Sources clock closes inserter 2 at the end of the window cycle, without the wrapped closing tick,
    // and wakes no inserter in vain.
    const selected_at_four = expected_at_four.alternatives[expected_at_four.selected_index];
    selected_at_four.assessment.wake_ups_per_minute = 0;
    selected_at_four.windows = {
        ...selected_at_four.windows,
        "inserter:2": [
            { start: 16, end: 95 }, { start: 112, end: 191 }, { start: 208, end: 287 }, { start: 304, end: 381 },
            { start: 400, end: 479 }, { start: 496, end: 575 }, { start: 592, end: 671 }, { start: 688, end: 767 },
            { start: 784, end: 863 },
        ],
    };
    expect(projection(generateClockAlternatives(config))).toEqual(expected_at_four);
    expect(runBackendCounts()?.answered.seam).toBeGreaterThan(0);

    recipe.energy_required = 6;
    FactorioDataService.initialize(data);
    let refusal: unknown;
    try { generateClockAlternatives(config); }
    catch (error) { refusal = error; }
    expect(refusal).toBeInstanceOf(FeasibilityError);
    expect(refusal).toMatchObject(expected.refusal);
});
