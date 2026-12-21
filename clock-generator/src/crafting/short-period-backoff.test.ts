import { expect, it, vi } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { runShortPeriodClock } from "./alternatives-tasks";
import { quiet } from "./generate-blueprint-test-helpers";
import * as planning from "./plan/core-check";
import { primaryDefinition } from "./alternatives-definitions";
import { withoutOutsideSupply } from "../config/outside-supply";

it("ends the early short-period search after the initial swing count and one backoff", async () => {
    const config = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
    const plan = vi.spyOn(planning, "coreShortPeriodPlan").mockImplementation(build => ({
        swings: build.overrides?.terminal_swing_count ?? 602,
        divisor: null,
    }));
    try {
        expect(runShortPeriodClock(config, { logger: quiet })).toBeNull();
        expect(plan.mock.calls.map(([build]) => build.overrides?.terminal_swing_count))
            .toEqual([config.overrides?.terminal_swing_count, 601]);
    } finally {
        plan.mockRestore();
    }
});

it("tries the grouped option when primary planning first hits the cycle limit", async () => {
    const sample = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
    const result = primaryDefinition(withoutOutsideSupply(sample), { logger: quiet }).run();
    expect(result.swing_backoff_report?.primitive_grouped_attempt?.strategy).toBe("primitive-grouped");
}, 120_000);
