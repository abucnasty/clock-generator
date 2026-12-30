import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";

/** The clocks of the build when its inserters are numbered from `first`, with the windows of each inserter by its place in the list */
function clocksFrom(config: Config, first: number) {
    const inserters = config.inserters.map((inserter, index) => ({ ...inserter, id: first + index }));
    const { alternatives, selected_index } = generateClockAlternatives({ ...config, inserters }, { logger: quiet });
    return {
        selected: alternatives[selected_index].id,
        clocks: alternatives.map(({ id, verdict, assessment, result }) => ({
            id, verdict, items_per_second: assessment.items_per_second, wake_ups_per_minute: assessment.wake_ups_per_minute,
            windows: inserters.map(inserter => result.clock_windows[`inserter:${inserter.id}`]),
        })),
    };
}

describe("a build has the same clocks when the numbers of its inserters go from 9 to 10", () => {
    it.each([["AUTOMATION_SCIENCE_240", "coordinated_sources"], ["LOGISTIC_SCIENCE_240", "takt_batches_observed"]] as const)("%s", async (key, selected) => {
        const config = await loadConfigFromFile(config_paths[key]);
        const renumbered = clocksFrom(config, 9);
        expect(renumbered.selected).toBe(selected);
        expect(renumbered).toEqual(clocksFrom(config, 1));
    });
});
