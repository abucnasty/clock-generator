import { isItemRef, type ItemRef } from "clock-generator/light";
import recipePictures from '../data/recipePictures.json';

/** The recipes the game draws apart from the item of their name: public/icons has <name>-recipe.png for each */
const OWN_PICTURE = new Set(recipePictures);

/** Public icon URL for an item, entity, or recipe name; null when the name has no sprite file. */
export function factorioIconPath(name: string | ItemRef, recipe = false): string | null {
    const prototype = isItemRef(name) ? name.name : name;
    const iconName = prototype.toLowerCase().replace(/_/g, '-');
    if (iconName === '' || iconName === 'no-item') return null;
    return `/icons/${recipe && OWN_PICTURE.has(iconName) ? `${iconName}-recipe` : iconName}.png`;
}
