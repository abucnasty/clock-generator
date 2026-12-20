import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import { generateClockAlternatives } from "./alternatives";
import { isNotChecked } from "./shared-lane-verdict-types";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

// The rocket fuel sample at two copies: its nutrient inserters carry only the biochambers' fuel, on clocks of their own
// that the planner makes, and the copies share the bioflux and jellynut lanes of belt 1. The run of the copies takes
// those inserters on the planner's clocks, every copy's on the clock of its twin in the first copy.
describe("a build of copies with inserters that carry only fuel", () => {
    it("checks the lanes its copies share", async () => {
        const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        const generated = generateClockAlternatives({ ...config, setpoint: { ...config.setpoint, copies: 2, items_per_second: 120 } }, { logger: quiet });
        const held = generated.alternatives.filter(alternative => alternative.assessment.holds);
        expect(held.length).toBeGreaterThan(0);
        for (const alternative of generated.alternatives) {
            expect([alternative.id, (alternative.assessment.shared_lane_losses ?? []).filter(isNotChecked)]).toEqual([alternative.id, []]);
        }
        for (const alternative of held) {
            const lanes = alternative.checked_lanes?.rows.filter(row => row.belt_id === 1).map(row => row.state.kind);
            expect([alternative.id, lanes?.length, lanes?.every(kind => kind === "holds" || kind === "short")]).toEqual([alternative.id, 2, true]);
        }
    });
});
