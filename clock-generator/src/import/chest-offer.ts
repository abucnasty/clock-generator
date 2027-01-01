import { ItemSet, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import { recipeItems, type FlowsData } from './flows-helpers';

/**
 * The items a rocket silo uses for rocket parts: they go into its input slots and never come out. The caller says which
 * recipe the silo has: the flows read the blueprint's first, the silo checks always take the prototype's fixed one.
 */
export const siloIngredients = (data: FlowsData, recipe: string | undefined, quality: ItemQuality = "normal"): ItemRef[] =>
    recipe === undefined ? [] : recipeItems(data, recipe, "ingredients", quality);

/** The items of a vehicle's or rocket silo's initial `contents` that can come out of it: positive count, and for a rocket silo excluding its fixed recipe's ingredients. */
export function extractableChestContents(
    contents: readonly { item: ItemRef; count: number }[],
    silo_ingredients: readonly ItemRef[] = [],
): ItemRef[] {
    return contents
        .filter(entry => entry.count > 0 && !silo_ingredients.some(ingredient => sameItem(ingredient, entry.item)))
        .map(entry => entry.item);
}

/** What a plain container, vehicle, or rocket silo offers to an inserter taking from it. */
export type ChestOffer = {
    /** Items the chest can give to a taker; `null` when nothing is known yet. */
    items: ItemSet | null;
    /** Items guaranteed by blueprint slot filters (absent once stated contents replace those filters). */
    proven: ItemSet;
    /** True when stated contents supply the full starting state. */
    has_stated_contents: boolean;
};

/**
 * What a plain container, vehicle, or rocket silo offers:
 * when `stated_contents` is provided, it replaces `slot_filters` as a source (yielding stated items plus incoming feeds)
 * without making stated items proven blueprint feeds. Otherwise non-empty `slot_filters` apply, falling back to `incoming`.
 * Stated containers with an unknown incoming feed are re-solved without `stated_contents` in `flows-solve.ts`.
 */
export function chestOffer(
    slot_filters: ItemSet,
    incoming: ItemSet | undefined,
    stated_contents?: ItemSet,
): ChestOffer {
    if (stated_contents !== undefined) {
        return {
            items: new ItemSet([...stated_contents, ...(incoming ?? [])]),
            proven: new ItemSet(),
            has_stated_contents: true,
        };
    }
    return {
        items: slot_filters.size > 0 ? slot_filters : incoming ?? null,
        proven: slot_filters,
        has_stated_contents: false,
    };
}
