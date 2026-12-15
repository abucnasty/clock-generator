import { compareItems, itemLabel, itemRefOf, ItemSet, sameItem, type ItemRef } from "./item-ref";

declare const item: ItemRef;
declare const items: ItemRef[];
declare const optional: ItemRef | null;
declare const extended: ItemRef & { source: string };
declare const numbers: number[];
declare const edges: { from: number; to: number; item: ItemRef }[];
declare const text: string;

items[0] === items[1]; // unsafe: identity
new Set<ItemRef>(); // unsafe: collection
new Map<ItemRef, number>(); // unsafe: collection
items.includes(item); // unsafe: search
`${item}#1`; // unsafe: text
items.join(); // unsafe: text
items.sort(); // unsafe: text
typeof optional !== "string"; // unsafe: typeof
switch (item) { default: break; } // unsafe: identity
declare function consumeSet(items: ReadonlySet<ItemRef>): void; // unsafe: collection
items.map(String); // unsafe: text
item !== extended; // unsafe: identity

const unique = <T>(xs: readonly T[]) => [...new Set(xs)];
const alike = <T>(xs: readonly T[]) => unique(xs).length === 1;
unique(items); // unsafe: generic
alike(items); // unsafe: generic
[items].map(unique); // unsafe: generic
class Cache<K> {
    readonly rows = new Map<K, number>();
}
new Cache<ItemRef>(); // unsafe: generic
JSON.parse(text) as unknown as { item: ItemRef }; // unsafe: cast
const record: { item: ItemRef } = JSON.parse(text); // unsafe: any

optional === null;
sameItem(item, extended);
new ItemSet(items);
items.sort(compareItems);
itemLabel(item);
new Map<string, ItemRef>();
unique(numbers);
unique(edges);
itemRefOf(JSON.parse(text).item, "r.item");
