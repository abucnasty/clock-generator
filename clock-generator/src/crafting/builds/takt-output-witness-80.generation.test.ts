import path from "node:path";
import { expect, it, vi } from "vitest";
import { decompressed } from "../../../tests/committed-data.cjs";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import * as witness from "../plan/takt-output-witness";
import { taktWitnessEligible } from "../alternatives/takt-witness-task";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

it("attempts no witness for a build whose ordinary clock holds", async () => {
    const gears = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
    expect(taktWitnessEligible(gears)).toBe(true);
    const maker = vi.spyOn(witness, "outputWitnessClock");
    try {
        const generated = generateClockAlternatives(gears, { logger: quiet });
        expect(generated.alternatives[generated.selected_index]).toMatchObject({ id: "takt_batches_observed", assessment: { holds: true } });
        expect(maker).not.toHaveBeenCalled();
    } finally {
        maker.mockRestore();
    }
});

it("keeps the forced one-swing refusal at 80/s without attempting a witness", async () => {
    const config = await parseConfig(decompressed(path.join(__dirname, "..", "fixtures", "takt-output-only.json.zst")));
    const maker = vi.spyOn(witness, "outputWitnessClock");
    try {
        const forced = generateClockAlternatives({ ...config, setpoint: { ...config.setpoint, items_per_second: 80 },
            overrides: { ...config.overrides, terminal_swing_count: 1 } }, { logger: quiet });
        expect(forced.alternatives.map(clock => [clock.id, clock.verdict])).toEqual([["euclidean_swings", "unstable"]]);
        expect(forced.not_made).toContainEqual(expect.objectContaining({
            id: "planned-belt-slack", reason: expect.stringContaining("dropped 7808 against 7744"),
        }));
        expect(maker).not.toHaveBeenCalled();
    } finally {
        maker.mockRestore();
    }
});
