import {beforeAll, describe, expect, it} from "vitest";
import {loadConfigFromFile} from "../config/loader";
import {config_paths} from "../config/config-paths";
import type {Config} from "../config/schema";
import {generateClockAlternatives, planClockAlternatives, type ClockAlternativesResult} from "./generate-blueprint";
import {quiet, withSearches, SEARCH_MAKERS} from "./generate-blueprint-test-helpers";

// Compare the ordinary clocks even when recovery opens the searches on both paths.
describe("the searches only run when they are needed", () => {
    describe("utility science, where a clock made without a search is stable", () => {
        let config: Config;
        let searched: ClockAlternativesResult;

        beforeAll(async () => {
            config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120);
            searched = generateClockAlternatives(withSearches(config), {logger: quiet});
        });

        it("lists the clocks made without a search in the same order either way", () => {
            const ordinary = generateClockAlternatives(config, {logger: quiet});
            const by_default = ordinary.alternatives.filter(it => !SEARCH_MAKERS.includes(it.maker) && it.maker !== "time_study_smaller").map(it => it.id);
            expect(searched.alternatives.filter(it => !SEARCH_MAKERS.includes(it.maker) && it.maker !== "time_study_smaller").map(it => it.id)).toEqual(by_default);
        });

        it("plans the searches as tasks that wait for the others, and as tasks like the others when the config asks for them", () => {
            const waiting = (planned: Config) => planClockAlternatives(planned, {logger: quiet}).tasks.filter(task => task.only_when_needed).map(task => task.id);
            // Round-Robin Polling, shorter window cycle, where no planned count holds, and with metered takers are fallbacks: they wait either way
            expect(waiting(config)).toEqual([...SEARCH_MAKERS, "primitive-grouped", "metered-takers"]);
            expect(waiting(withSearches(config))).toEqual(["primitive-grouped", "metered-takers"]);
        });
    });
});
