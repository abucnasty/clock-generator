import { expect, it } from "vitest";
import { bioflux, jellynut } from "../../../tests/crafting/by-product-builds";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet, rocketFuelSample } from "../generate-blueprint-test-helpers";

/** The seeds leave on a belt that states 7.5 a second of them, which would ask 375 crafts a second of a machine that makes 2 or 4 */
it.each([
    ["jellynut processing", jellynut([7.5])],
    ["two copies of it", jellynut([7.5], { copies: 2, items_per_second: 8 })],
    ["bioflux, whose jelly comes with the seeds", bioflux([7.5])],
])("%s has a stable clock", (_, config) => {
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    expect(alternatives[selected_index].verdict).toBe("stable");
});

// a window takes one hand of seeds: were more to come between two windows, they would fill the output and stop the machine
it.each([1, 4])("rocket fuel is stable with a seed inserter that takes a hand of %i", async (hand) => {
    const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
    config.inserters.find(it => it.id === 11)!.stack_size = hand;
    const { alternative } = await rocketFuelSample(config, []);
    expect(alternative("planned-belt-slack").verdict).toBe("stable");
    expect(alternative("planned-belt-slack").assessment.items_per_second).toBe(60);
});
