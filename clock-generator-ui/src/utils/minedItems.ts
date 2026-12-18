/** What a drill can mine here: the resources whose name is an item (ores, stone, coal), not a fluid's (crude oil, a vent) */
export function minedItemNamesOf(resource_names: readonly string[], item_names: readonly string[]): string[] {
    const items = new Set(item_names);
    return resource_names.filter(name => items.has(name));
}

/** Why a drill's resource has no quality to choose */
export const MINED_NO_QUALITY = 'Drills mine normal quality';
