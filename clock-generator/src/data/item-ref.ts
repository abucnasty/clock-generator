export const ITEM_QUALITIES = ["normal", "uncommon", "rare", "epic", "legendary"] as const;
export type ItemQuality = typeof ITEM_QUALITIES[number];

/** The prototype and quality of an item or fluid. */
export interface ItemRef {
    readonly name: string;
    readonly quality: ItemQuality;
}

export function isItemQuality(value: unknown): value is ItemQuality {
    return ITEM_QUALITIES.some(quality => quality === value);
}

export function isItemRef(value: unknown): value is ItemRef {
    return value !== null && typeof value === "object"
        && "name" in value && typeof value.name === "string" && value.name.length > 0 && !value.name.includes("/")
        && "quality" in value && isItemQuality(value.quality);
}

export function itemRef(name: string, quality: ItemQuality = "normal"): ItemRef {
    const value = { name, quality };
    return itemRefOf(value, "item");
}

/** Decode an item from a wire response. The wire always supplies its quality. */
export function itemRefOf(value: unknown, where: string): ItemRef {
    if (!isItemRef(value)) throw new Error(`${where}: expected an item with a name and quality`);
    return value;
}

export function itemRefOrNullOf(value: unknown, where: string): ItemRef | null {
    return value === null ? null : itemRefOf(value, where);
}

export function sameItem(a: ItemRef | null | undefined, b: ItemRef | null | undefined): boolean {
    if (a === null || a === undefined) return b === null || b === undefined;
    return a.name === b?.name && a.quality === b?.quality;
}

export function compareItems(a: ItemRef, b: ItemRef): number {
    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    return ITEM_QUALITIES.indexOf(a.quality) - ITEM_QUALITIES.indexOf(b.quality);
}

export function itemLabel(item: ItemRef, prototypeName: (name: string) => string = name => name): string {
    const name = prototypeName(item.name);
    if (item.quality === "normal") return name;
    const quality = item.quality[0].toUpperCase() + item.quality.slice(1);
    return `${quality} ${name.charAt(0).toLowerCase() + name.slice(1)}`;
}

export function itemLabelInError(item: ItemRef, prototypeName: (name: string) => string = name => name): string {
    return `Item "${prototypeName(item.name)}" (${item.quality} quality)`;
}

/** Value-keyed items, held in memory only. Convert entries to arrays before serialization. */
export class ItemMap<V> {
    private readonly by_name = new Map<string, Map<ItemQuality, V>>();
    private count = 0;

    constructor(entries?: Iterable<readonly [ItemRef, V]>) {
        if (entries) for (const [item, value] of entries) this.set(item, value);
    }

    get size(): number {
        return this.count;
    }

    get(item: ItemRef): V | undefined {
        return this.by_name.get(item.name)?.get(item.quality);
    }

    has(item: ItemRef): boolean {
        return this.by_name.get(item.name)?.has(item.quality) ?? false;
    }

    set(item: ItemRef, value: V): this {
        let qualities = this.by_name.get(item.name);
        if (qualities === undefined) {
            qualities = new Map();
            this.by_name.set(item.name, qualities);
        }
        if (!qualities.has(item.quality)) this.count++;
        qualities.set(item.quality, value);
        return this;
    }

    delete(item: ItemRef): boolean {
        const qualities = this.by_name.get(item.name);
        if (qualities === undefined || !qualities.delete(item.quality)) return false;
        if (qualities.size === 0) this.by_name.delete(item.name);
        this.count--;
        return true;
    }

    *entries(): IterableIterator<[ItemRef, V]> {
        for (const [name, qualities] of this.by_name) {
            for (const [quality, value] of qualities) yield [{ name, quality }, value];
        }
    }

    *keys(): IterableIterator<ItemRef> {
        for (const [item] of this.entries()) yield item;
    }

    *values(): IterableIterator<V> {
        for (const qualities of this.by_name.values()) yield* qualities.values();
    }

    forEach(visit: (value: V, item: ItemRef) => void): void {
        for (const [item, value] of this) visit(value, item);
    }

    [Symbol.iterator](): IterableIterator<[ItemRef, V]> {
        return this.entries();
    }
}

export class ItemSet {
    private readonly items = new ItemMap<true>();

    constructor(items?: Iterable<ItemRef>) {
        if (items) for (const item of items) this.add(item);
    }

    get size(): number {
        return this.items.size;
    }

    add(item: ItemRef): this {
        this.items.set(item, true);
        return this;
    }

    has(item: ItemRef): boolean {
        return this.items.has(item);
    }

    delete(item: ItemRef): boolean {
        return this.items.delete(item);
    }

    values(): IterableIterator<ItemRef> {
        return this.items.keys();
    }

    forEach(visit: (item: ItemRef) => void): void {
        for (const item of this) visit(item);
    }

    [Symbol.iterator](): IterableIterator<ItemRef> {
        return this.values();
    }
}

/** The prototype and quality of a machine's recipe. */
export interface RecipeRef {
    readonly name: string;
    readonly quality: ItemQuality;
}

export function isRecipeRef(value: unknown): value is RecipeRef {
    return isItemRef(value);
}

export function recipeRef(name: string, quality: ItemQuality = "normal"): RecipeRef {
    return recipeRefOf({ name, quality }, "recipe");
}

export function recipeRefOf(value: unknown, where: string): RecipeRef {
    if (!isRecipeRef(value)) throw new Error(`${where}: expected a recipe with a name and quality`);
    return value;
}

export function sameRecipe(a: RecipeRef | null | undefined, b: RecipeRef | null | undefined): boolean {
    return sameItem(a, b);
}

export function compareRecipes(a: RecipeRef, b: RecipeRef): number {
    return compareItems(a, b);
}

export function recipeLabel(recipe: RecipeRef, prototypeName?: (name: string) => string): string {
    return itemLabel(recipe, prototypeName);
}

export function recipeLabelInError(recipe: RecipeRef, prototypeName: (name: string) => string = name => name): string {
    return recipe.name.length === 0
        ? "A recipe with no name"
        : `Recipe "${prototypeName(recipe.name)}" (${recipe.quality} quality)`;
}

/** What a machine is told whose recipe the game data does not have: the recipe by its name as the build gives it */
export function unknownRecipeText(recipe: RecipeRef): string {
    return `${recipe.name} is not in the game data. Choose another recipe.`;
}

/** Value-keyed recipes, held in memory only. */
export class RecipeMap<V> extends ItemMap<V> {}
export class RecipeSet extends ItemSet {}
