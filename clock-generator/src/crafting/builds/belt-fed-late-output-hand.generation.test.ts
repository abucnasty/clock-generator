import "../../data/factorio-data-file";
import { describe, expect, it } from "vitest";
import { ConfigSchema, type Config } from "../../config";
import { gearsOfTwoPlateHands } from "../../../tests/configs/gears-of-two-plate-hands";
import { generateClockAlternatives } from "../alternatives/alternatives";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/**
 * One assembling machine between two belts, with stack inserters and output stacks of 4. An output hand needs more input hands
 * than the machine takes in at once, so they are spread over the crafts of the output hand
 */
async function oneMachine(recipe: string, ingredient: string, items_per_second: number, [input_hand, output_hand]: number[]): Promise<Config> {
    const config = await gearsOfTwoPlateHands();
    const [made, taken] = [recipe, ingredient].map(name => ({ name, quality: "normal" as const }));
    config.setpoint = { ...config.setpoint, item: made, items_per_second };
    Object.assign(config.machines[0], { recipe: made, prototype: "assembling-machine-3", crafting_speed: 1.25 });
    for (const lane of config.belts[0].lanes) lane!.ingredient = taken;
    config.belts[1].lanes[1]!.ingredient = made;
    Object.assign(config.inserters[0], { filters: [taken], stack_size: input_hand });
    Object.assign(config.inserters[1], { filters: [made], stack_size: output_hand });
    return ConfigSchema.parse(config);
}

describe("a belt-fed machine whose output hand needs more input hands than one window can take", () => {
    it.each([
        { recipe: "iron-chest", ingredient: "iron-plate", rate: 2, hands: [16, 16] },
        { recipe: "iron-chest", ingredient: "iron-plate", rate: 1, hands: [16, 16] },
        { recipe: "steel-chest", ingredient: "steel-plate", rate: 2, hands: [16, 16] },
        { recipe: "stone-furnace", ingredient: "stone", rate: 2, hands: [16, 16] },
        { recipe: "iron-gear-wheel", ingredient: "iron-plate", rate: 2, hands: [3, 16] },
    ])("gets a stable clock: $recipe at $rate a second, hands $hands", async ({ recipe, ingredient, rate, hands }) => {
        const { alternatives, selected_index } = generateClockAlternatives(await oneMachine(recipe, ingredient, rate, hands), { logger: quiet });
        expect(alternatives[selected_index].verdict).toBe("stable");
        expect(alternatives[selected_index].assessment.items_per_second).toBe(rate);
    });
});
