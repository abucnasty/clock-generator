import { createHash } from "node:crypto";
import path from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { parseConfig } from "../config/loader";
import type { Config } from "../config/schema";
import { clockIdentity } from "./clock-identity";
import { generateClockAlternatives } from "./generate-blueprint";
import { quiet } from "./generate-blueprint-test-helpers";
import * as witness from "./plan/takt-output-witness";

let config: Config;

beforeAll(async () => {
    const fixture = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
    config = { ...fixture, setpoint: { ...fixture.setpoint, items_per_second: 80 } };
});

// The full 80/s generation includes the second tightening pass and can take about 17 minutes on a hosted runner.
it("keeps the holding 80/s clock without attempting a witness", () => {
    const maker = vi.spyOn(witness, "outputWitnessClock");
    try {
        const generated = generateClockAlternatives(config, { logger: quiet });
        const selected = generated.alternatives[generated.selected_index];
        // The ordinary 80/s clock passes tightening before export.
        expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(871.4101239669421, 9);
        expect(createHash("sha256").update(JSON.stringify(clockIdentity(selected.result.subtick ?? selected.result))).digest("hex"))
            .toBe("23e2e56a7cbfa3c7940d18dbddfac1fc26bc7012ea262a9b3ccdbb6f3e0ec712");
        expect(maker).not.toHaveBeenCalled();
    } finally {
        maker.mockRestore();
    }
}, 1_200_000);

it("keeps the forced one-swing refusal at 80/s without attempting a witness", () => {
    const maker = vi.spyOn(witness, "outputWitnessClock");
    try {
        const forced = generateClockAlternatives({ ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } }, { logger: quiet });
        expect(forced.alternatives.map(clock => [clock.id, clock.verdict])).toEqual([["euclidean_swings", "unstable"]]);
        expect(forced.not_made).toContainEqual(expect.objectContaining({
            id: "planned-belt-slack", reason: expect.stringContaining("dropped 7808 against 7744"),
        }));
        expect(maker).not.toHaveBeenCalled();
    } finally {
        maker.mockRestore();
    }
});
