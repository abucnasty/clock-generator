import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateQuietClockAlternatives } from "./alternatives";

const selectedOf = ({ alternatives, selected_index }: ReturnType<typeof generateQuietClockAlternatives>) => alternatives[selected_index];

describe("a search that tries losses only on the clock it selects", () => {
    it("keeps the clock that is composed from a clock its maker made again after a loss it does not get back from", async () => {
        const selected = selectedOf(generateQuietClockAlternatives(await loadConfigFromFile(config_paths.PRODUCTION_SCIENCE_120_TWO_BELTS)));
        expect(selected.id).toBe("coordinated_sources");
        expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(10.714, 3);
        expect(selected.assessment.disturbance_trial?.survives).toBe(true);
    });
});
