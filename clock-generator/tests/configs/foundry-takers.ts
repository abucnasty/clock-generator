import { config_paths } from "../../src/config/config-paths";
import { loadConfigFromFile } from "../../src/config/loader";
import type { Config } from "../../src/config/schema";

// Parts of the utility science 320 build (UTILITY_SCIENCE_320_METERED_TAKERS), small enough to generate in seconds: a foundry casts low
// density structure and hands it to two or three assemblers, each with one belt-fed input and one output. The rates, speeds and hands are
// chosen for what the clocks do on them, not taken from a build in the game.

const isMachine = (end: { type: string; id: number }, ids: readonly number[]) => end.type === "machine" && ids.includes(end.id);
const setSpeeds = (config: Config, foundry: number, assembler: number) => {
    for (const machine of config.machines) {
        if (machine.prototype === "foundry") machine.crafting_speed = foundry;
        if (machine.prototype === "assembling-machine-3") machine.crafting_speed = assembler;
    }
};
const CHEST = 1;
const chestOf = (name: string) => ({ id: CHEST, type: "infinity-chest", item_filter: [{ item_name: { name, quality: "normal" }, request_count: 100 }] });

export interface OneFoundryOptions {
    /** The assemblers the foundry feeds: 1 and 2, or 1, 2 and 5 */
    readonly takers?: 2 | 3;
    readonly copies?: number;
    readonly foundry_speed?: number;
    readonly assembler_speed?: number;
}

/**
 * Foundry 3 (plastic from a chest by inserter 8) and the assemblers it feeds by inserters 5, 6 and 9 (`takers`), 16 packs a second each a
 * copy. The assemblers take from belt 5 by inserters 2, 3 and 10 and put onto belt 4 by inserters 1, 4 and 13. With the defaults no clock
 * made before Round-Robin Polling with metered takers is stable: a window cycle is 360 ticks and each taker has a turn every 120.
 */
export async function oneFoundry({ takers = 3, copies = 1, foundry_speed = 190, assembler_speed = 70 }: OneFoundryOptions = {}): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS));
    const kept = takers === 3 ? [1, 2, 3, 5] : [1, 2, 3];
    const PLASTIC_HAND = 8;
    config.machines = config.machines.filter(machine => kept.includes(machine.id));
    config.inserters = config.inserters.filter(it => it.id === PLASTIC_HAND || [it.source, it.sink].every(end => end.type !== "machine" || isMachine(end, kept)));
    const plastic = config.inserters.find(it => it.id === PLASTIC_HAND)!;
    plastic.source = { type: "chest", id: CHEST };
    config.chests = [chestOf("plastic-bar")] as Config["chests"];
    config.belts = config.belts.filter(belt => belt.id === 4 || belt.id === 5);
    setSpeeds(config, foundry_speed, assembler_speed);
    config.setpoint = { ...config.setpoint, items_per_second: 16 * takers * copies, copies };
    return config;
}

/**
 * Two groups of a foundry and two assemblers about one plant that makes the plastic of both (machine 4), 64 packs a second a copy:
 * foundry 3 with assemblers 1 and 2, foundry 7 with assemblers 6 and 8. With Search deeper the first group's clock on both groups is
 * recommended.
 */
export async function twoFoundries({ copies = 1 }: { readonly copies?: number } = {}): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS));
    const left_out = [5, 9];
    config.machines = config.machines.filter(machine => !left_out.includes(machine.id));
    config.inserters = config.inserters.filter(it => ![it.source, it.sink].some(end => isMachine(end, left_out)));
    const COAL_HAND = 7;
    config.inserters.find(it => it.id === COAL_HAND)!.stack_size = 15;
    setSpeeds(config, 100, 85);
    config.setpoint = { ...config.setpoint, items_per_second: 64 * copies, copies };
    return config;
}
