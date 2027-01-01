import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";

// The built engine calls the shortening and selected check through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const tasks = requireBuilt("../../../dist/crafting/alternatives/alternatives-tasks.js") as typeof import("../alternatives/alternatives-tasks");
const selected_check = requireBuilt("../../../dist/crafting/trial/selected-clock-check.js") as typeof import("../trial/selected-clock-check");

afterEach(() => { vi.restoreAllMocks(); });

async function generated(sample: keyof typeof config_paths, overrides?: Record<string, unknown>) {
    const pre = vi.spyOn(tasks, "preTightenSelectedOnBuild");
    const shortenings = vi.spyOn(tasks, "tightenSelectedOnBuild");
    const base = await loadConfigFromFile(config_paths[sample]);
    const config = overrides ? { ...base, overrides: { ...base.overrides, ...overrides } } : base;
    const { alternatives, selected_index, skipped_searches } = generateClockAlternatives(config, { logger: quiet });
    const wakeUps = (id: string) => alternatives.find(it => it.id === id)?.assessment.wake_ups_per_minute;
    return {
        alternatives,
        selected: alternatives[selected_index],
        skipped_searches,
        wakeUps,
        pre_shortened: pre.mock.calls.map(([, { id }]) => id),
        shortened: shortenings.mock.calls.map(([, { id, fewer_wake_ups_than }]) => [id, fewer_wake_ups_than]),
    };
}

// Shortening before composition reaches 0 wakeups on time_study_windows, so Coordinated Sources is deferred with no skipped-search offer.
it("pre-shortens the leading clock to 0 wakeups and defers Coordinated Sources", async () => {
    const { selected, skipped_searches, wakeUps, pre_shortened, shortened } = await generated("CHEMICAL_SCIENCE_240_SHARED_FOUNDRY");
    expect(pre_shortened).toEqual(["time_study_windows"]);
    expect(shortened).toEqual([]);
    expect(skipped_searches).not.toContain("Coordinated Sources");
    expect(selected).toMatchObject({ id: "time_study_windows", verdict: "stable", assessment: { holds: true, wake_ups_per_minute: 0, items_per_second: expect.closeTo(240 / 5.5) } });
    expect(wakeUps("coordinated_sources")).toBeUndefined();
}, 120_000);

it("keeps the clock of Coordinated Sources where pre-screening shows the displaced clock cannot beat it", async () => {
    const { alternatives, wakeUps, pre_shortened, shortened } = await generated("ACCUMULATOR_320");
    expect(pre_shortened).toEqual(["time_division_windows"]);
    expect(shortened).toEqual([["coordinated_sources", undefined]]);
    const sources = alternatives.find(it => it.id === "coordinated_sources");
    expect(sources).toMatchObject({ id: "coordinated_sources", verdict: "stable" });
    expect(sources!.assessment.wake_ups_per_minute).toBeCloseTo(44.444);
    // listed with the windows it had
    expect(wakeUps("time_division_windows")).toBeCloseTo(918.519);
}, 120_000);

it("defers Coordinated Sources by default on utility science and brings back its 6-combinator clock with search_for_fewer_wake_ups", async () => {
    const regular = await generated("UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT");
    expect(regular.skipped_searches).not.toContain("Coordinated Sources");
    expect(regular.selected).toMatchObject({ id: "time_study_windows", verdict: "stable", assessment: { wake_ups_per_minute: 0 } });
    expect(regular.alternatives.find(it => it.id === "coordinated_sources")).toBeUndefined();

    const deeper = await generated("UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT", { search_for_fewer_wake_ups: true });
    expect(deeper.skipped_searches).not.toContain("Coordinated Sources");
    const sources = deeper.alternatives.find(it => it.id === "coordinated_sources");
    expect(sources).toBeDefined();
    expect(sources!.verdict).toBe("stable");
    expect((sources!.result.modulo_blueprint ?? sources!.result.blueprint).entities).toHaveLength(6);
}, 120_000);

it("runs Coordinated Sources when the pre-tightened 0-wakeup clock fails its longer check", async () => {
    const realCheck = selected_check.checkFinishedClock;
    let first = true;
    vi.spyOn(selected_check, "checkFinishedClock").mockImplementation((...args) => {
        if (first) {
            first = false;
            return {
                answer: "falls_short",
                loss: { start: "full", clock_tick: 0, output_items_per_window_cycle: 0, expected_output_items: 1, items_per_second: 0, rate_off_target: -1 },
            };
        }
        return realCheck(...args);
    });
    const { alternatives, selected, skipped_searches, pre_shortened } = await generated("CHEMICAL_SCIENCE_240_SHARED_FOUNDRY");
    expect(pre_shortened).toEqual(["time_study_windows"]);
    expect(skipped_searches).not.toContain("Coordinated Sources");
    expect(alternatives.some(it => it.id === "coordinated_sources")).toBe(true);
    expect(selected.verdict).toBe("stable");
    expect(selected.assessment.holds).toBe(true);
}, 120_000);
