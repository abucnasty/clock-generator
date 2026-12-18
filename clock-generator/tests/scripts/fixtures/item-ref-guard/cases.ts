import { compareItems, itemLabel, itemRefOf, ItemSet, sameItem, type ItemRef } from "./item-ref";

declare const item: ItemRef;
declare const items: ItemRef[];
declare const optional: ItemRef | null;
declare const extended: ItemRef & { source: string };
declare const numbers: number[];
declare const edges: { from: number; to: number; item: ItemRef }[];
declare const text: string;

void (items[0] === items[1]); // unsafe: identity
new Set<ItemRef>(); // unsafe: collection
new Map<ItemRef, number>(); // unsafe: collection
items.includes(item); // unsafe: search
void `${item}#1`; // unsafe: text
items.join(); // unsafe: text
items.sort(); // unsafe: text
void (typeof optional !== "string"); // unsafe: typeof
switch (item) { default: break; } // unsafe: identity
export declare function consumeSet(items: ReadonlySet<ItemRef>): void; // unsafe: collection
items.map(String); // unsafe: text
void (item !== extended); // unsafe: identity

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
export const record: { item: ItemRef } = JSON.parse(text); // unsafe: any

void (optional === null);
sameItem(item, extended);
new ItemSet(items);
items.sort(compareItems);
itemLabel(item);
new Map<string, ItemRef>();
unique(numbers);
unique(edges);
itemRefOf(JSON.parse(text).item, "r.item");

import { sameRecipe, recipeLabel, RecipeSet, type RecipeRef } from "./item-ref";
declare const recipes: RecipeRef[];
declare const recipe: RecipeRef;
declare const optional_recipe: RecipeRef | null;

void (recipes[0] === recipes[1]); // unsafe: identity
new Set<RecipeRef>(); // unsafe: collection
recipes.includes(recipe); // unsafe: search
void `machine:${recipe}`; // unsafe: text
void (typeof optional_recipe === "string"); // unsafe: typeof
alike(recipes); // unsafe: generic
JSON.parse(text) as unknown as { recipe: RecipeRef }; // unsafe: cast
export const config: { recipe: RecipeRef } = JSON.parse(text); // unsafe: any

void (optional_recipe === null);
sameRecipe(recipe, recipes[0]);
new RecipeSet(recipes);
recipeLabel(recipe);
