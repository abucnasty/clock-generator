import { expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { quiet } from "../generate-blueprint-test-helpers";
import { disturbanceTrialOf } from "../trial/trial-long-run";

// that the generator makes a stable clock with windows on both inserters is held by the record (config-STONE_BRICK_HALF_DRILL_BELT)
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
