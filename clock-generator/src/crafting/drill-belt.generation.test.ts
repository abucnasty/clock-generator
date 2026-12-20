import { resolve } from "node:path";
import { expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import { disturbanceTrialOf } from "./trial-long-run";

it("finds a recovery repeat with the drill feeding a steady belt", async () => {
    const config = await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT);
    const report = disturbanceTrialOf({ ...config, overrides: { terminal_swing_count: 24 } }, {
        "inserter:1": [{ start: 482, end: 490 }, { start: 1250, end: 1258 }, { start: 2018, end: 2026 }, { start: 2786, end: 2794 }],
        "inserter:2": [{ start: 1, end: 576 }],
    }, 2880, 24, quiet);
    expect(report.survives).toBe(true);
    expect(report.undisturbed.trials[0].proven).toBe(true);
    expect(report.undisturbed.trials[0].output_per_bin.length).toBeLessThan(40);
});

it("clocks both inserters at half a stone brick per second from the drill-fed belt", async () => {
    const config = await loadConfigFromFile(resolve("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json"));
    const generated = generateClockAlternatives(config, { logger: quiet });
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.verdict).toBe("stable");
    expect(Object.keys(selected.result.clock_windows).sort()).toEqual(["inserter:1", "inserter:2"]);
    expect(selected.result.stability_check.as_built?.holds).toBe(true);
});
