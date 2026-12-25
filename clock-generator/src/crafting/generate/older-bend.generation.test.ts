import { expect, it } from "vitest";
import { OLDER_BENDS, olderBendBuild } from "../../../tests/config/older-bends";
import { ConfigSchema } from "../../config/schema";
import { quiet } from "../generate-blueprint-test-helpers";
import { generateClockForConfig } from "./generate-clock";

it.each(OLDER_BENDS)("a saved build whose right bend does not name its physical lines gets a clock with $name", bend => {
    const config = ConfigSchema.parse(olderBendBuild(bend));
    expect(config.inserters[0].source).toMatchObject({ pickup_lane_lines: [1, 2] });
    const clock = generateClockForConfig(config, { logger: quiet });
    expect(clock.stability_check.actual_output_items).toBeGreaterThan(0);
    expect(clock.simulation_duration.ticks).toBeGreaterThan(0);
});
