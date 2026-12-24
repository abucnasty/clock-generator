import { config_paths } from "../../src/config/config-paths";
import { loadConfigFromFile } from "../../src/config/loader";
import type { Config } from "../../src/config/schema";

/**
 * The bulk gear wheel sample with stack inserters of 16 and output stacks of 4, both input lanes full: an output hand of 16 gears needs
 * two hands of 16 plates, so a clock that takes one plate hand a window cycle moves its output only every other window cycle
 */
export async function gearsOfTwoPlateHands(): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK));
    for (const inserter of config.inserters) Object.assign(inserter, { prototype: "stack-inserter", stack_size: 16 });
    config.belts[1].lanes[1]!.stack_size = 4;
    config.setpoint = { ...config.setpoint, copies: 1, items_per_second: 2 };
    return config;
}
