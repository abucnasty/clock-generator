import "../../data/factorio-data-file";
import { expect, it } from "vitest";
import { gearsIntoSteelChest } from "../../../tests/configs/gears-into-steel-chest";
import { generateClockAlternatives } from "../alternatives/alternatives";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/**
 * The first plan moves a hand of gears only every other period, and the period it records is one of those. The chest that only fills
 * keeps the whole state from repeating, so what the plan moves is counted over the repeat of all but that stock, and the chest has room
 * for what one loss trial makes but not for what all of them make
 */
it("gives a machine that fills a steel chest a stable clock whose output hand needs two hands of plates", () => {
    const { alternatives, selected_index } = generateClockAlternatives(gearsIntoSteelChest(), { logger: quiet });
    const { verdict, assessment } = alternatives[selected_index];
    expect(assessment.items_per_second).toBe(1.25);
    expect(verdict).toBe("stable");
});
