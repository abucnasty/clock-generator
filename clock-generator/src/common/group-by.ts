/** Adds `value` to the list at `key`, creating a list when `key` is absent. Changes the list it finds in place. */
export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key);
    if (list === undefined) map.set(key, [value]);
    else list.push(value);
}

/** Groups `items` by `keyOf` into a Map, keeping the order in which keys and items were added. */
export function groupBy<T, K>(items: Iterable<T>, keyOf: (item: T) => K): Map<K, T[]> {
    const groups = new Map<K, T[]>();
    for (const item of items) pushTo(groups, keyOf(item), item);
    return groups;
}
