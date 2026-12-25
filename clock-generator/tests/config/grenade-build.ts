import type { Config } from "../../src/config";
import { config_paths } from "../../src/config/config-paths";
import { loadConfigFromFile } from "../../src/config/loader";

let loaded: Promise<Config> | undefined;

/**
 * The grenade build (GRENADE_240_FILLS_BELT_EXACTLY): seven copies 12 tiles apart drop onto a turbo belt of two lanes. Inserters 1 and 2
 * stand in one row 3 tiles apart on the north line, inserters 7 and 8 in the other row. The file is read once: every caller gets a copy
 * of its own, with its change.
 */
export const grenade = async (change?: (config: Config) => void): Promise<Config> => {
    const config = structuredClone(await (loaded ??= loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY)));
    change?.(config);
    return config;
};

/** A clock that starts each inserter's hand at the ticks given */
export const starts = (ticks: Record<number, number>) => new Map(Object.entries(ticks).map(([id, tick]) => [Number(id), [tick]]));
