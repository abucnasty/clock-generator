export interface ItemRef {
    readonly name: string;
    readonly quality: "normal" | "uncommon";
}

export declare function sameItem(a: ItemRef, b: ItemRef): boolean;
export declare function compareItems(a: ItemRef, b: ItemRef): number;
export declare function itemLabel(item: ItemRef): string;
export declare function itemRefOf(value: unknown, where: string): ItemRef;
export declare class ItemSet {
    constructor(items: Iterable<ItemRef>);
}
