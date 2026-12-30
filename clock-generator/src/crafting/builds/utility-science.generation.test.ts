import {describe, expect, it} from "vitest";
import {loadConfigFromFile} from "../../config/loader";
import {config_paths} from "../../config/config-paths";
import type {Config} from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { planClockAlternatives } from "../alternatives/alternatives-plan";
import {quiet, withSearches, SEARCH_MAKERS} from "../generate-blueprint-test-helpers";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// Compare the ordinary clocks even when recovery opens the searches on both paths.
describe("the searches only run when they are needed", () => {
    describe("where a clock made without a search is stable", () => {
        it("lists the clocks made without a search in the same order either way", async () => {
            const config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
            const searched = generateClockAlternatives(withSearches(config), {logger: quiet});
            const ordinary = generateClockAlternatives(config, {logger: quiet});
            const by_default = ordinary.alternatives.filter(it => !SEARCH_MAKERS.includes(it.maker) && it.maker !== "time_study_smaller").map(it => it.id);
            expect(by_default).toHaveLength(3);
            expect(searched.alternatives.filter(it => SEARCH_MAKERS.includes(it.maker)).map(it => it.maker)).toEqual(["derived", "full-hand"]);
            expect(searched.alternatives.filter(it => !SEARCH_MAKERS.includes(it.maker) && it.maker !== "time_study_smaller").map(it => it.id)).toEqual(by_default);
        });

        it("plans the searches as tasks that wait for the others, and as tasks like the others when the config asks for them", async () => {
            const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120);
            const waiting = (planned: Config) => planClockAlternatives(planned, {logger: quiet}).tasks.filter(task => task.only_when_needed).map(task => task.id);
            // Round-Robin Polling, shorter window cycle, where no planned count holds, and with metered takers are fallbacks: they wait either way
            expect(waiting(config)).toEqual([...SEARCH_MAKERS, "primitive-grouped", "metered-takers"]);
            expect(waiting(withSearches(config))).toEqual(["primitive-grouped", "metered-takers"]);
        });
    });
});
