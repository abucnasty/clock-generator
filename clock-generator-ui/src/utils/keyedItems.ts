import { compareItems, ItemMap, ItemSet, type ItemRef } from 'clock-generator/light';

/** Match each item and occurrence to a React key even when the input is reordered. */
export function keyedItems(items: readonly ItemRef[]): { item: ItemRef; key: string }[] {
    const distinct = [...new ItemSet(items)].sort(compareItems);
    const indices = new ItemMap(distinct.map((item, index) => [item, index] as const));
    const copies = new ItemMap<number>();
    return items.map(item => {
        const copy = (copies.get(item) ?? 0) + 1;
        copies.set(item, copy);
        return { item, key: `${indices.get(item)}-${copy}` };
    });
}
