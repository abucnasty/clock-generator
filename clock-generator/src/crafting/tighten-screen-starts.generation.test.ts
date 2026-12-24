import { expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";

// Screened on every fourth start alone, this clock of 24 ticks takes a cut that its other starts refuse. The maker's clock is then
// lost with it, and the build ships one of 4692 wake-ups per minute.
it("screens a tightened clock of a short window cycle on every start", async () => {
    const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const { verdict, assessment, result } = alternatives[selected_index];
    expect(verdict).toBe("stable");
    expect(result.simulation_duration.ticks).toBe(24);
    expect(assessment.wake_ups_per_minute).toBeLessThan(1600);
}, 120_000);
