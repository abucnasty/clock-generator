import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { infinityBeltVerdict, type BeltBufferConfig } from "./belt-buffer";
import type { ChestConfig, Config, InfinityChestConfig } from "./schema";

/** The slots of an infinity chest of the game data, which a belt buffer has */
const INFINITY_CHEST = "infinity-chest";

/** A rocket silo whose cargo is taken out continuously, as the model reads it. `stands_for` is what every text calls it */
export type SiloWithoutCargo = InfinityChestConfig & { stands_for: "rocket-silo" };

export const isSiloWithoutCargo = (chest: ChestConfig): chest is SiloWithoutCargo => "stands_for" in chest;

/**
 * The chest as the model reads it: an infinity chest that keeps the one item a belt pickup gives it (belt-buffer.ts) is a
 * chest of the infinity chest's slots of that item, a rocket silo whose cargo is taken out continuously is an infinity
 * chest that removes every item (one that keeps it has no `remove_cargo`), and any other chest is itself. The config keeps the chest as the user set it; only the
 * model's readers and the core handoff see this row.
 */
export function chestAsModelled(config: BeltBufferConfig, chest: ChestConfig, data?: Pick<FactorioData, "chest">): ChestConfig {
    if (chest.type === "rocket-silo" && chest.remove_cargo === true) {
        const silo: SiloWithoutCargo = { type: INFINITY_CHEST, id: chest.id, item_filter: [], remove_unfiltered_items: true,
            ...(chest.position !== undefined && { position: chest.position }), stands_for: "rocket-silo" };
        return silo;
    }
    if (chest.type === "rocket-silo" && "remove_cargo" in chest) {
        const { remove_cargo: _, ...stores } = chest;
        return stores;
    }
    const verdict = infinityBeltVerdict(config, chest);
    if (verdict?.kind !== "buffer") return chest;
    const slots = data === undefined ? FactorioDataService.findChest(INFINITY_CHEST)?.inventory_size : data.chest?.[INFINITY_CHEST]?.inventory_size;
    if (slots === undefined) throw new Error(`the game data has no ${INFINITY_CHEST}`);
    const position = "position" in chest ? chest.position : undefined;
    return { type: "buffer-chest", id: chest.id, storage_size: slots, item_filter: verdict.item, prototype: INFINITY_CHEST,
        ...(position !== undefined && { position }) };
}

/** The chest as a member of a copy of the build: a rocket silo belongs to its copy also where its cargo is taken out */
export const chestInCopy = (config: BeltBufferConfig, chest: ChestConfig, data?: Pick<FactorioData, "chest">): ChestConfig =>
    chest.type === "rocket-silo" ? chest : chestAsModelled(config, chest, data);

/** The config with every chest as the model reads it (chestAsModelled), its inserters untouched; the same object when no chest changes */
export function withBeltBuffers<T extends Pick<Config, "chests" | "inserters" | "belts">>(config: T): T {
    if (!config.chests?.length) return config;
    let changed = false;
    const chests = config.chests.map(chest => {
        const modelled = chestAsModelled(config, chest);
        if (modelled !== chest) changed = true;
        return modelled;
    });
    return changed ? { ...config, chests } : config;
}
