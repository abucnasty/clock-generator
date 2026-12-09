// The names FactorioIcon can be given, which decide the icons public/icons has to hold. FactorioIcon draws
// /icons/<name>.png for the recipes, items, fluids, resources and drills of the game data the page loads, and for
// the few names the page's own source spells out.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = path.join(UI_ROOT, 'src');

export const ICONS_DIR = path.join(UI_ROOT, 'public', 'icons');
const FACTORIO_DATA_FILE = path.resolve(UI_ROOT, '..', 'clock-generator', 'resources', 'data-filtered.json');

/** The file FactorioIcon loads for a name, without the .png */
function iconFileName(name) {
    return name.toLowerCase().replace(/_/g, '-');
}

/** Each name the game data offers the page: what the forms list, and what the results name an ingredient or a product by */
function dataNames(data) {
    const names = new Set([
        ...Object.keys(data.recipe),
        ...Object.keys(data.item),
        ...Object.keys(data.resource),
        ...Object.keys(data['mining-drill']),
    ]);
    for (const recipe of Object.values(data.recipe)) {
        // a recipe with no ingredients or results has {} in place of the list
        for (const product of [recipe.ingredients, recipe.results].filter(Array.isArray).flat()) {
            names.add(product.name);
        }
    }
    return names;
}

/** What a drill can put out: the resources and what mining them yields */
function minedNames(data) {
    const names = new Set(Object.keys(data.resource));
    for (const resource of Object.values(data.resource)) {
        const minable = resource.minable ?? {};
        if (minable.result) {
            names.add(minable.result);
        }
        for (const result of minable.results ?? []) {
            names.add(result.name);
        }
    }
    return names;
}

/** The names of the game the page's source (not its tests) spells out, like the belt and drill types and the inserter it draws */
function sourceNames(known) {
    const names = new Set();
    for (const file of readdirSync(SOURCE_DIR, { recursive: true })) {
        // tests are not drawn: a name only a test spells (a refused chest's prototype, say) needs no icon
        if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) {
            continue;
        }
        const source = readFileSync(path.join(SOURCE_DIR, file), 'utf8');
        for (const [, literal] of source.matchAll(/['"`]([a-z0-9][a-z0-9_-]*)['"`]/g)) {
            if (known.has(literal)) {
                names.add(literal);
            }
        }
    }
    return names;
}

/**
 * The recycling recipes the page draws an icon for: each is the picture of the item it recycles with the recycling arrows
 * around it, so the page has one wherever it has the item's. Recycling recipes of items with no icon (barrels, hidden
 * and debug items) have none either.
 */
export function recyclingIcons() {
    const data = JSON.parse(readFileSync(FACTORIO_DATA_FILE, 'utf8'));
    return Object.entries(data.recipe)
        .filter(([, recipe]) => (recipe.categories ?? []).includes('recycling') && Array.isArray(recipe.ingredients) && recipe.ingredients.length === 1)
        .map(([name, recipe]) => ({ icon: iconFileName(name), item: iconFileName(recipe.ingredients[0].name) }));
}

/**
 * `requested`: every icon file the page can ask for, which are the icons worth keeping.
 * `required`: the icons the page cannot do without, as it draws them for any config: the names in its own source, the
 * drills, the crafting machines (the Machine picker), and the resources and what they yield. The other names come from
 * the whole game data, mods and hidden recipes included, and many of them have no icon; FactorioIcon draws nothing for those.
 */
export function iconNames() {
    const data = JSON.parse(readFileSync(FACTORIO_DATA_FILE, 'utf8'));
    const names = dataNames(data);
    // FactorioIcon renders the No item marker as an inline SVG, so it needs no PNG asset.
    // the Machine picker draws every crafting machine of the data
    const required = [...sourceNames(names), ...Object.keys(data['mining-drill']), ...Object.keys(data.crafting_machine ?? {}), ...minedNames(data)].filter(name => name !== 'no-item');
    return {
        requested: new Set([...names].map(iconFileName)),
        required: new Set(required.map(iconFileName)),
    };
}
