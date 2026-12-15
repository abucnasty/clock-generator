import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { infinityBeltVerdict, type BeltBufferConfig } from "./belt-buffer";
import type { ChestConfig, Config } from "./schema";

/** The slots of an infinity chest of the game data, which a belt buffer has */
const INFINITY_CHEST = "infinity-chest";

/**
 * The chest as the model reads it: an infinity chest that keeps the one item a belt pickup gives it (belt-buffer.ts) is a
 * chest of the infinity chest's slots of that item; any other chest is itself. The config keeps the infinity chest as
 * the user set it; only the model's readers and the core handoff see this row.
 */
export function chestAsModelled(config: BeltBufferConfig, chest: ChestConfig, data?: FactorioData): ChestConfig {
    const verdict = infinityBeltVerdict(config, chest);
    if (verdict?.kind !== "buffer") return chest;
    const slots = data === undefined ? FactorioDataService.findChest(INFINITY_CHEST)?.inventory_size : data.chest?.[INFINITY_CHEST]?.inventory_size;
    if (slots === undefined && data !== undefined) return chest;
    if (slots === undefined) throw new Error(`the game data has no ${INFINITY_CHEST}`);
    const position = "position" in chest ? chest.position : undefined;
    return { type: "buffer-chest", id: chest.id, storage_size: slots, item_filter: verdict.item, prototype: INFINITY_CHEST,
        ...(position !== undefined && { position }) };
}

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
