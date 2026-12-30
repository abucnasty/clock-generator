import type { Config } from '../../config';
import type { ChestConfig } from '../../config/schema';
import { ChestType } from '../../common/entity-types';
import { FactorioDataService } from '../../data/factorio-data-service';
import { itemRef, ItemSet, type ItemRef } from '../../data/item-ref';

/**
 * The only items a container takes, each once; none where it takes any item. A car, a tank or a wagon with a free slot takes any
 * item. One whose slots are all blocked takes nothing in the game, and counts here as one without a choice of items.
 */
function chosenItemsOf(chest: ChestConfig): ItemRef[] {
    if (chest.type === ChestType.BUFFER_CHEST) return [chest.item_filter];
    if (!("slot_filters" in chest) || chest.slot_filters === undefined) return [];
    const quality = "quality" in chest ? chest.quality : undefined;
    const has_free_slot = new Set(chest.slot_filters.map(filter => filter.slot)).size < FactorioDataService.containerSlots(chest.type, quality ?? "normal");
    if (has_free_slot) return [];
    // a config that was not parsed may leave the quality of an item out
    return [...new ItemSet(chest.slot_filters.flatMap(({ item }) => item === undefined ? [] : [itemRef(item.name, item.quality)]))];
}

/** An infinity chest never fills up with an item it has a row of. The engine refuses a row for 0 items and a second row for an item. */
function endlessChestFor(chest: ChestConfig): ChestConfig {
    const items = chosenItemsOf(chest);
    return { type: ChestType.INFINITY_CHEST, id: chest.id, item_filter: items.map(item_name => ({ item_name, request_count: 1 })),
        remove_unfiltered_items: items.length === 0, position: chest.position };
}

/**
 * The build with a chest that never fills up in place of each chest, car, tank, wagon or silo that an inserter fills and no
 * inserter empties. It takes the items the container takes (`chosenItemsOf`). The game does not do this: there the container
 * fills up and stops the build, whatever the clock. But robots, a train, a launch or the user can empty it, and a full one would
 * refuse a clock that holds and hide the loss of one that does not.
 */
export function withRoomForTheOutput(config: Config): Config {
    const emptied = new Set(config.inserters.flatMap(({ source }) => source.type === "chest" ? [source.id] : []));
    const filled = new Set(config.inserters.flatMap(({ sink }) => sink.type === "chest" ? [sink.id] : []));
    return { ...config, chests: config.chests?.map(chest => chest.type === ChestType.INFINITY_CHEST || emptied.has(chest.id) || !filled.has(chest.id) ? chest
        : endlessChestFor(chest)) };
}
