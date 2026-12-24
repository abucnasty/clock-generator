import { isItemRef, isRecipeRef, itemLabel, recipeLabel, type ItemRef, type RecipeRef } from 'clock-generator/light';

/**
 * The in-game English names of items and recipes, and the search over them. The names come from the `names` key of
 * data-filtered.json (made when the game data is dumped); the config and every JSON keep the ids.
 */

/** The names by id: items (fluids and entities too) and recipes apart, as a recipe and an item of one id can differ */
export interface GameNames {
    item: Record<string, string>;
    recipe: Record<string, string>;
}

/** No names: every id shows as itself */
export const NO_NAMES: GameNames = { item: {}, recipe: {} };

/** Only the table's own entries, so that `constructor` or `__proto__` come back as typed */
function own(table: Record<string, string>, id: string): string | undefined {
    return Object.hasOwn(table, id) ? table[id] : undefined;
}

/** The name of an item at its quality. Prototype names are used for entity labels. */
export function itemName(names: GameNames, item: ItemRef | string): string {
    return isItemRef(item) ? itemLabel(item, name => plainItemName(names, name)) : plainItemName(names, item);
}

/** The game name of an item without its quality. */
export function plainItemName(names: GameNames, item: ItemRef | string): string {
    const name = isItemRef(item) ? item.name : item;
    return own(names.item, name) ?? name;
}

/** The name of a recipe id, else of the item of that id, else the id itself */
export function recipeName(names: GameNames, id: string | RecipeRef): string {
    const nameOf = (name: string) => own(names.recipe, name) ?? itemName(names, name);
    return isRecipeRef(id) ? recipeLabel(id, nameOf) : nameOf(id);
}

/** The name of an icon's id, which is an item or a recipe: the item's, else the recipe's, else the id */
export function iconName(names: GameNames, id: string): string {
    return own(names.item, id) ?? own(names.recipe, id) ?? itemName(names, id);
}

const NAME_TOKEN = /Expected one of: .*|\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()[\]{}]+|[\w.%+@/\\-]*\/[\w.%+@/\\-]+|\(([^()]+)\)|\b[a-z0-9]+(?:[-_][a-z0-9]+)+\b/g;

/**
 * Text the engine wrote with ids in it, with each known id said as its game name: "Machine 1 (logistic-science-pack)" is
 * "Machine 1 (Logistic science pack)", and "needs iron-plate" is "needs Iron plate". An id of one word is named only in
 * brackets, so that "inserter" in a sentence stays a word; anything unknown is left as it is. In brackets the id is a recipe's
 * (a machine's), outside them an item's (a recipe's where there is no such item). The values that a field of a configuration
 * file takes ("Expected one of: ", from zod-issues.ts of the engine) stay as they are, since the file has to state them so.
 */
export function nameIdsInText(names: GameNames, text: string): string {
    const known = (id: string) => Object.hasOwn(names.recipe, id) || Object.hasOwn(names.item, id);
    return text.replace(NAME_TOKEN, (whole, inner: string | undefined) => {
        if (inner !== undefined) return `(${known(inner) ? recipeName(names, inner) : inner})`;
        if (whole.includes('/')) return whole;
        if (!known(whole)) return whole;
        return Object.hasOwn(names.item, whole) ? itemName(names, whole) : recipeName(names, whole);
    });
}

/** A name with its id after it for a hover, "Iron plate (iron-plate)"; the id alone when it has no other name */
export function nameWithId(name: string, id: string): string {
    return name === id ? name : `${name} (${id})`;
}

/** Ids of mods and the editor, which no build is made of: Editor Extensions, Recipe Calculator, Region Cloner and the parameter signals */
const INTERNAL_ID = /^(ee-|rcalc-|region-cloner_|parameter-)/;

/**
 * The ids a picker offers: without the mod and internal ids, and without those in `hidden` (the data's hidden entries).
 * A build that already holds one still shows it; the picker keeps its chosen value.
 */
export function pickerIds(ids: readonly string[], hidden: ReadonlySet<string> = new Set()): string[] {
    return ids.filter((id) => !INTERNAL_ID.test(id) && !hidden.has(id));
}

/** The ids of the recipes the game data marks `hidden`, in the data's order */
export function hiddenRecipeIds(recipes: Record<string, { hidden?: boolean }> | undefined): string[] {
    return Object.entries(recipes ?? {}).filter(([, recipe]) => recipe.hidden === true).map(([id]) => id);
}

/** Lower case, with dashes, underscores and punctuation as single spaces: "Fluoroketone (Cold)" and `fluoroketone-cold` agree */
export function normalizeForSearch(text: string): string {
    return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function words(query: string): string[] {
    const normalized = normalizeForSearch(query);
    return normalized === '' ? [] : normalized.split(' ');
}

/** Whether every word of the query is in the name or the id, in any order; an empty query matches everything */
export function matchesQuery(query: string, id: string, name: string): boolean {
    const haystack = `${normalizeForSearch(name)} ${normalizeForSearch(id)}`;
    return words(query).every((word) => haystack.includes(word));
}

/** How good a match is, lower is better: the whole name or id, the name's start, the id's start, a later word of the name, anywhere */
function matchTier(query: string, id: string, name: string): number {
    const normalized_name = normalizeForSearch(name);
    const normalized_id = normalizeForSearch(id);
    if (normalized_name === query || normalized_id === query) return 0;
    if (normalized_name.startsWith(query)) return 1;
    if (normalized_id.startsWith(query)) return 2;
    if (` ${normalized_name}`.includes(` ${query}`)) return 3;
    return 4;
}

/**
 * The ids that match the query, best first (see `matchTier`); ids of one tier keep their order. An empty query
 * returns every id in its order. `label` gives an id's name.
 */
export function searchIds(query: string, ids: readonly string[], label: (id: string) => string): string[] {
    const normalized = normalizeForSearch(query);
    if (normalized === '') return [...ids];
    const tiers: string[][] = [[], [], [], [], []];
    for (const id of ids) {
        const name = label(id);
        if (matchesQuery(normalized, id, name)) tiers[matchTier(normalized, id, name)].push(id);
    }
    return tiers.flat();
}
