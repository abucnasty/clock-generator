import { filtersExclude } from "./inserter-filters";
import { isItemRef, ItemSet, type ItemRef } from "../data/item-ref";

/**
 * An infinity chest that a belt pickup drops into, read as a chest of the one item the pickup moves. This module holds
 * the one verdict that every reader shares: the scope check, the parse, the model's chest readers, the core handoff and
 * the page. It reads neither zod, the schema nor the game data, so the page can use it on its main thread.
 */

/** What the verdict reads of an inserter, of a config or of the form */
export interface BeltBufferInserter {
    source: { type: string; id: number };
    sink: { type: string; id: number };
    filters?: readonly ItemRef[];
    filter_mode?: string;
}

/** What the verdict reads of a config or of the form: its inserters and its belts' lanes */
export interface BeltBufferConfig {
    inserters: readonly BeltBufferInserter[];
    belts?: readonly { id: number; lanes: readonly { ingredient: ItemRef | null }[] }[];
}

/** What the verdict reads of a chest; the filter rows of an infinity chest may be left out (an older paste) or blank (the form) */
export interface BeltBufferChest {
    type: string;
    id: number;
    item_filter?: unknown;
    remove_unfiltered_items?: boolean;
}

/**
 * What an infinity chest that a belt pickup drops into is: one that removes unfiltered items, one with filter rows, one
 * that two or more items reach, or a buffer of the one item the pickups move
 */
export type InfinityBeltVerdict =
    | { kind: "removes" }
    | { kind: "filters" }
    | { kind: "several"; items: ItemRef[] }
    | { kind: "buffer"; item: ItemRef };

/** The items a belt pickup moves: the lane items of its belt that its filters leave in; a lane with no item moves nothing */
export function beltPickupItemsOf(config: Pick<BeltBufferConfig, "belts">, inserter: Pick<BeltBufferInserter, "source" | "filters" | "filter_mode">): ItemRef[] {
    if (inserter.source.type !== "belt") return [];
    const belt = config.belts?.find(it => it.id === inserter.source.id);
    return [...new ItemSet(filteredBeltItems((belt?.lanes ?? []).map(lane => lane.ingredient), inserter))];
}

/** The represented belt items the inserter's filters admit, in their source order. */
export function filteredBeltItems(items: Iterable<ItemRef | null>, inserter: Pick<BeltBufferInserter, "filters" | "filter_mode">): ItemRef[] {
    const filters = { filters: inserter.filters ? [...inserter.filters] : undefined, filter_mode: inserter.filter_mode as "whitelist" | "blacklist" | undefined };
    return [...items].filter((item): item is ItemRef => item !== null && !filtersExclude(filters, item));
}

/** The items the belt pickups into a chest move, each once */
export function beltBufferItemsOf(config: BeltBufferConfig, chest_id: number): ItemRef[] {
    const items = config.inserters.filter(inserter => inserter.sink.type === "chest" && inserter.sink.id === chest_id)
        .flatMap(inserter => beltPickupItemsOf(config, inserter));
    return [...new ItemSet(items)];
}

/** The filter rows that name an item: a missing list is none, and a blank row of the form is left out */
export function namedRows(chest: BeltBufferChest): unknown[] {
    if (!Array.isArray(chest.item_filter)) return [];
    return chest.item_filter.filter((row: unknown) => row !== null && typeof row === "object"
        && "item_name" in row && isItemRef(row.item_name));
}

/**
 * The verdict on an infinity chest that a belt pickup moving an item drops into; null for any other chest, and for one
 * that no such pickup drops into. The first that holds: it removes unfiltered items, it has a filter row of any item and
 * any count, two or more items reach it, or it is a buffer of the one item.
 */
export function infinityBeltVerdict(config: BeltBufferConfig, chest: BeltBufferChest): InfinityBeltVerdict | null {
    if (chest.type !== "infinity-chest") return null;
    const items = beltBufferItemsOf(config, chest.id);
    if (items.length === 0) return null;
    if (chest.remove_unfiltered_items === true) return { kind: "removes" };
    if (namedRows(chest).length > 0) return { kind: "filters" };
    if (items.length > 1) return { kind: "several", items };
    return { kind: "buffer", item: items[0] };
}

/**
 * Whether the chest is an empty infinity chest that keeps what it is given (removal off, no filter row that names an item)
 * whose belt pickups move no item, while at least one pickup has an active filter.
 * The scope check judges such a chest as one that a belt pickup fills (inserter-scope.ts), so the parse and the page do
 * not ask for removal for it.
 */
export function isBeltChestOfNoItem(config: BeltBufferConfig, chest: BeltBufferChest): boolean {
    if (chest.type !== "infinity-chest" || chest.remove_unfiltered_items === true || namedRows(chest).length > 0) return false;
    if (beltBufferItemsOf(config, chest.id).length > 0) return false;
    return config.inserters.some(inserter => inserter.source.type === "belt" && inserter.sink.type === "chest" && inserter.sink.id === chest.id
        && (inserter.filters?.length ?? 0) > 0);
}

/** Whether the chest is an infinity chest that keeps the one item a belt pickup gives it: a chest of that item */
export function isBeltBuffer(config: BeltBufferConfig, chest: BeltBufferChest): boolean {
    return infinityBeltVerdict(config, chest)?.kind === "buffer";
}

/** The ids of the infinity chests that keep the one item a belt pickup gives them, in the order of the config */
export function beltBufferChestIdsOf(config: BeltBufferConfig & { chests?: readonly BeltBufferChest[] }): number[] {
    return (config.chests ?? []).filter(chest => isBeltBuffer(config, chest)).map(chest => chest.id);
}

/**
 * The filter rows of an infinity chest; none where a config that was not parsed leaves the member out. The parse fills it,
 * so this only keeps the readers of an unparsed config, which the engine's entry points accept, from failing.
 */
export function filterRowsOf<Row>(chest: { item_filter?: readonly Row[] }): readonly Row[] {
    return Array.isArray(chest.item_filter) ? chest.item_filter : [];
}
