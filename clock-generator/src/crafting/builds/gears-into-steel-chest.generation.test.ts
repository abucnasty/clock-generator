import "../../data/factorio-data-file";
import { expect, it } from "vitest";
import { gearsIntoSteelChest } from "../../../tests/configs/gears-into-steel-chest";
import { generateClockAlternatives } from "../alternatives/alternatives";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/**
 * The first plan moves a hand of gears only every other period, and the period it records is one of those. The chest that only fills
 * keeps the whole state from repeating, so what the plan moves is counted over the repeat of all but that stock. The loss trials
 * together make more than the chest holds, so they run with room for it, and there the state repeats after each loss
 */
it("gives a machine that fills a steel chest a stable clock whose output hand needs two hands of plates", () => {
    const { alternatives, selected_index } = generateClockAlternatives(gearsIntoSteelChest(), { logger: quiet });
    const { verdict, assessment } = alternatives[selected_index];
    expect(assessment.items_per_second).toBe(1.25);
    expect(verdict).toBe("stable");
    const recovery = assessment.proof_ledger!.filter(row => row.part === "recovery");
    expect(new Set(recovery.map(row => row.status))).toEqual(new Set(["proved"]));
});
