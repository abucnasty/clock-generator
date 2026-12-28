import { FactorioDataService } from "../data/factorio-data-service";
import { itemRef, ItemSet, sameItem, type ItemRef } from "../data/item-ref";
import { filterRowsOf } from "./belt-buffer";
import { filtersExclude } from "./inserter-filters";
import { chestAsModelled } from "./modelled-chest";
import { chestAcceptsItem } from "./chest-acceptance";
import { recipeForItemTransfers } from "./output-transfer";
import type { Config } from "./schema";

/**
 * Every item that a chest of the build may ever hold. It asks what the build shows to be impossible, not
 * what it shows to happen: an item is left out only where no source gives it, or a filter or the chest itself keeps it
 * out. It counts what a chest holds at the start, however little, every result of a recipe, whatever its chance, every
 * item of a belt, each quality as an item of its own, and what an item spoils into, on every way through the build. The
 * order is that of the ways: a chest's drills come first. With `spoils` false it leaves out what gets there only because
 * another item spoils, there or on its way.
 */
export function itemsChestMayHold(config: Config, chest_id: number, spoils = true): ItemRef[] {
    const held = new Map<string, ItemSet>();
    const key = ({ type, id }: { type: string; id: number }) => `${type}:${id}`;
    const chests = new Map((config.chests ?? []).map(chest => [chest.id, chestAsModelled(config, chest)]));
    const itemsAt = (at: string): ItemSet => held.get(at) ?? new ItemSet();
    let grows: boolean;
    const put = (at: string, given: ItemRef): void => {
        const items = itemsAt(at);
        for (let item: ItemRef | null = given; item !== null && !items.has(item); item = spoils ? spoiledFrom(item) : null) {
            items.add(item);
            grows = true;
        }
        held.set(at, items);
    };
    const drop = (sink: { type: string; id: number }, item: ItemRef): void => {
        const chest = sink.type === "chest" ? chests.get(sink.id) : undefined;
        // a machine gives its results on, and of what it gets only what spoils in it
        if (sink.type === "machine") {
            const spoiled = spoils ? spoiledFrom(item) : null;
            if (spoiled !== null) put(key(sink), spoiled);
        } else if (chest === undefined || (chest.type === "infinity-chest" ? !removes(chest, item) : chestAcceptsItem(chest, item))) put(key(sink), item);
    };
    for (const { target, mined_item_name: { name, quality } } of config.drills?.configs ?? []) drop(target, itemRef(FactorioDataService.getResourceOrThrow(name).minable.result, quality));
    for (const belt of config.belts) for (const { ingredient } of belt.lanes) if (ingredient !== null) put(`belt:${belt.id}`, ingredient);
    for (const { id, recipe } of config.machines) for (const { type, name } of recipeForItemTransfers(recipe).results) if (type !== "fluid") put(`machine:${id}`, name);
    for (const [id, chest] of chests) {
        const at_start = chest.type === "infinity-chest" ? filterRowsOf(chest).filter(row => row.request_count > 0).map(row => row.item_name)
            : chest.type === "buffer-chest" ? [chest.item_filter] : (chest.contents ?? []).map(content => content.item);
        at_start.forEach(item => put(`chest:${id}`, item));
    }
    do {
        grows = false;
        for (const { id, result_target } of config.machines) if (result_target !== undefined) for (const item of [...itemsAt(`machine:${id}`)]) drop(result_target, item);
        for (const inserter of config.inserters) {
            const { source, sink } = inserter;
            const feeds = source.type === "belt" ? source.splitter_feeds ?? [] : [];
            const given = [...itemsAt(key(source)), ...feeds.flatMap(feed => [feed.item, ...itemsAt(`belt:${feed.belt}`)])];
            given.filter(item => !filtersExclude(inserter, item)).forEach(item => drop(sink, item));
        }
    } while (grows);
    return [...itemsAt(`chest:${chest_id}`)];
}

/** Whether an infinity chest removes what is put into it: every item that no filter row supplies, or one of count 0 */
const removes = (chest: { item_filter?: readonly { item_name: ItemRef; request_count: number }[]; remove_unfiltered_items?: boolean }, item: ItemRef): boolean => {
    const row = filterRowsOf(chest).find(({ item_name }) => sameItem(item_name, item));
    return row === undefined ? chest.remove_unfiltered_items === true : row.request_count <= 0;
};

/** What an item spoils into, in its own quality; null for one that does not spoil, or into nothing */
function spoiledFrom(item: ItemRef): ItemRef | null {
    const spoiled = FactorioDataService.itemPrototypeFields(item).spoil_result;
    return spoiled === undefined ? null : itemRef(spoiled, item.quality);
}
