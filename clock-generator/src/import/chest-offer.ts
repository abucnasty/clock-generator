import { ItemSet, sameItem, type ItemRef } from '../data/item-ref';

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
    /** True when stated contents supply the full starting state and no incoming feed is unknown. */
    has_stated_contents: boolean;
    /** True when at least one incoming feed is unknown, so a taker's whitelist still counts. */
    has_unknown_feed: boolean;
};

/**
 * What a plain container, vehicle, or rocket silo offers:
 * when `stated_contents` is provided, it replaces `slot_filters` as a source (yielding stated items plus incoming feeds)
 * without making stated items proven blueprint feeds. When `has_unknown_feed` is true, the container offers `null`
 * (matching an unstated chest with unknown contents): stated starting contents are not used until the user closes the
 * unknown feed by stating what the upstream chest holds or by filtering the inserter. Otherwise non-empty `slot_filters`
 * apply, falling back to `incoming`.
 */
export function chestOffer(
    slot_filters: ItemSet,
    incoming: ItemSet | undefined,
    stated_contents?: ItemSet,
    has_unknown_feed = false,
): ChestOffer {
    if (stated_contents !== undefined) {
        if (has_unknown_feed) {
            return { items: null, proven: new ItemSet(), has_stated_contents: false, has_unknown_feed: true };
        }
        return {
            items: new ItemSet([...stated_contents, ...(incoming ?? [])]),
            proven: new ItemSet(),
            has_stated_contents: true,
            has_unknown_feed: false,
        };
    }
    return {
        items: slot_filters.size > 0 ? slot_filters : incoming ?? null,
        proven: slot_filters,
        has_stated_contents: false,
        has_unknown_feed,
    };
}
