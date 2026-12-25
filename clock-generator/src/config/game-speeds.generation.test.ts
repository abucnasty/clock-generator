import { describe, expect, it } from "vitest";
import { automationScienceAt } from "../../tests/automation-science-at";
import { generateClockAlternatives } from "../crafting/alternatives/alternatives";

describe("a target at the maximum of a typed speed whose double in the game is a little lower", () => {
    it.each([[5.1375, 1.0275], [5.45, 1.09], [4.7, 0.94], [5.0125, 1.0025]])("gets a clock at speed %s that holds it", (speed, most) => {
        const { alternatives, selected_index } = generateClockAlternatives(automationScienceAt(speed, most));
        const { assessment, ranking } = alternatives[selected_index!];
        expect(assessment).toMatchObject({ holds: true, items_per_second: most });
        expect(ranking).toMatchObject({ meets_target_rate: true, holds_expected_output: true });
    });
});
