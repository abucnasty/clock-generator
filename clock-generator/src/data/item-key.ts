export const ITEM_QUALITIES = ["normal", "uncommon", "rare", "epic", "legendary"] as const;
type ItemQuality = typeof ITEM_QUALITIES[number];

function isItemQuality(quality: unknown): quality is ItemQuality {
    return ITEM_QUALITIES.some(known => known === quality);
}

/** Read an item identity. A bare name means normal, and the empty name is the empty lane sentinel. */
export function parseItemKey(key: string): { name: string; quality: ItemQuality } | null {
    const slash = key.indexOf("/");
    if (slash === -1) return { name: key, quality: "normal" };
    const quality = key.slice(slash + 1);
    return slash > 0 && isItemQuality(quality) ? { name: key.slice(0, slash), quality } : null;
}

/** Store normal quality as the bare prototype name. */
export function itemKey(name: string, quality: ItemQuality): string {
    if (name.includes("/")) throw new Error(`Invalid item prototype name: ${name}`);
    return quality === "normal" ? name : `${name}/${quality}`;
}

export function itemPrototypeName(key: string): string {
    const item = parseItemKey(key);
    if (item === null) throw new Error(`Invalid item key: ${key}`);
    return item.name;
}

/** An older machine row may carry a recipe quality for its label. */
export function recipeItemQuality(machine: { use_recipe_quality?: unknown; recipe_quality?: unknown }): ItemQuality | undefined {
    if (machine.use_recipe_quality !== true) return undefined;
    const quality = machine.recipe_quality ?? "normal";
    if (!isItemQuality(quality)) throw new Error(`Invalid recipe quality: ${String(quality)}`);
    return quality;
}
