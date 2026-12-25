import { afterEach, expect, it, vi } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { quiet } from "../generate-blueprint-test-helpers";
import * as check from "../trial/selected-clock-check";
import { generateClockAlternatives } from "./alternatives";
import { runCheckSelectedTask } from "./selected-check-task";

afterEach(() => { vi.restoreAllMocks(); });

it("checks the clock on the build without its outside supply, in a generation and as a worker's task", async () => {
    const given = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    const clocked = withoutOutsideSupply(given);
    expect(clocked.inserters.length).toBeLessThan(given.inserters.length);
    const calls: { config: Config; clock: check.FinishedClock; answer: check.SelectedClockCheck }[] = [];
    const checked = check.checkFinishedClock;
    vi.spyOn(check, "checkFinishedClock").mockImplementation((config, clock, ...rest) => {
        const answer = checked(config, clock, ...rest);
        calls.push({ config, clock, answer });
        return answer;
    });
    const { alternatives, selected_index } = generateClockAlternatives(given, { logger: quiet });
    const clock = check.finishedClockOf(alternatives[selected_index])!;
    expect(calls).toMatchObject([{ clock, answer: { answer: "holds" } }]);
    expect(runCheckSelectedTask(given, clock, { logger: quiet })).toEqual(calls[0].answer);
    expect(calls.map(it => it.config)).toEqual([clocked, clocked]);
});
