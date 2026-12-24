import { config_paths } from "../../src/config/config-paths";
import { loadConfigFromFile } from "../../src/config/loader";
import type { Config } from "../../src/config/schema";

/**
 * The bulk gear wheel sample at 2.4 gears a second, with a hand of 16 plates and an output hand of 3 gears: 8 output swings for every 3
 * swings of the plate inserter. Euclidean Swings is selected, with its enable windows shaped against ghost wakeups. With Search deeper Time
 * Study holds at 2 output swings and a repeat of 4 output cycles (600 ticks), and its one smaller trial, 1 swing and a repeat of 2
 * (150 ticks), is stable too: the plate inserter swings in three of every four of its enable windows.
 */
export async function gearsOfThree(): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK));
    const hand = (id: number, stack_size: number) => { config.inserters.find(it => it.id === id)!.stack_size = stack_size; };
    hand(1, 16);
    hand(2, 3);
    config.setpoint = { ...config.setpoint, items_per_second: 2.4 };
    return config;
}
