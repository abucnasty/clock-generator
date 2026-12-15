/** What a drill can mine here: the resources whose name is an item (ores, stone, coal), not a fluid's (crude oil, a vent) */
export function minedItemNamesOf(resourceNames: readonly string[], itemNames: readonly string[]): string[] {
    const items = new Set(itemNames);
    return resourceNames.filter(name => items.has(name));
}

/** Why a drill's resource has no quality to choose */
export const MINED_NO_QUALITY = 'Drills mine normal quality';
