import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";

// The built engine calls the shortening through the CommonJS exports that Node caches.
const requireBuilt = createRequire(__filename);
const tasks = requireBuilt("../../../dist/crafting/alternatives/alternatives-tasks.js") as typeof import("../alternatives/alternatives-tasks");

afterEach(() => { vi.restoreAllMocks(); });

async function generated(sample: keyof typeof config_paths) {
    const shortenings = vi.spyOn(tasks, "tightenSelectedOnBuild");
    const { alternatives, selected_index } = generateClockAlternatives(await loadConfigFromFile(config_paths[sample]), { logger: quiet });
    const wake_ups = (id: string) => alternatives.find(it => it.id === id)!.assessment.wake_ups_per_minute;
    return { selected: alternatives[selected_index], wake_ups, shortened: shortenings.mock.calls.map(([, { id, fewer_wake_ups_than }]) => [id, fewer_wake_ups_than]) };
}

// Before the shortening the two clocks have as many wakeups, and only the one that is not selected then can get below that
it("selects the clock that Coordinated Sources displaced where that one ends with fewer wakeups", async () => {
    const { selected, wake_ups, shortened } = await generated("CHEMICAL_SCIENCE_240_SHARED_FOUNDRY");
    expect(shortened).toEqual([["coordinated_sources", undefined], ["time_study_windows", 81_818]]);
    expect(selected).toMatchObject({ id: "time_study_windows", verdict: "stable", assessment: { holds: true, wake_ups_per_minute: 0, items_per_second: expect.closeTo(240 / 5.5) } });
    expect(wake_ups("coordinated_sources")).toBeCloseTo(81.818);
}, 120_000);

it("keeps the clock of Coordinated Sources where the other one does not get below it", async () => {
    const { selected, wake_ups, shortened } = await generated("ACCUMULATOR_320");
    expect(shortened.slice(0, 2)).toEqual([["coordinated_sources", undefined], ["time_division_windows", 44_444]]);
    expect(selected).toMatchObject({ id: "coordinated_sources", verdict: "stable" });
    expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(44.444);
    // listed with the windows it had
    expect(wake_ups("time_division_windows")).toBeCloseTo(918.519);
}, 120_000);
